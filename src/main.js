'use strict';
/**
 * O-MAPメーカー Electron メインプロセス。
 *
 * 役割はウィンドウ表示と IPC の橋渡しのみ。生成処理の実体は
 * src/pipeline.js（Node のみで完結し、テスト可能）。
 *
 * プライバシー設計: 本アプリの通信は、国土地理院のタイル／データ取得のみ。
 * 矩形の座標・地名・取得データ・認証情報を開発者のサーバーへ送る経路は
 * 一切ない（解析・ログ送信の仕組みも持たない）。
 *
 * 地理院ダウンロードサービスへのログインは、専用ウィンドウで公式
 * ログインページを開き、利用者本人が ID／パスワードを入力する方式。
 * アプリのコードがパスワードに触れることはない。ログインセッション
 * （Cookie）は Electron の専用セッション（persist:gsi、本人の PC 内のみ）
 * に保持し、ダウンロード API の呼び出しに使う。
 */
const { app, BrowserWindow, ipcMain, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');

const { generateFromRect } = require('./pipeline');
const { meshCodesForRect } = require('./mesh');
const { recommendZone, epsgOfZone } = require('./plane-rect');
const {
  createGsiClient,
  LOGIN_PAGE_URL,
  BLANK_PAGE_URL,
  ORIGIN,
} = require('./gsi-download');

/** 直近に生成した .omap（保存ダイアログ用に保持する） */
let lastGenerated = null;

/** 地理院ダウンロードサービス用セッションと API クライアント（遅延生成） */
let gsiSession = null;
let gsiClient = null;

function getGsiClient() {
  if (!gsiClient) {
    gsiSession = session.fromPartition('persist:gsi');
    gsiClient = createGsiClient({
      // セッションの Cookie を使う fetch（Electron 33 の session.fetch）。
      // 無い環境では global fetch に Cookie ヘッダを付けて代替する
      // （その場合、応答側の Cookie はセッションへ戻らない劣化動作になる）。
      fetchImpl: async (url, init = {}) => {
        if (typeof gsiSession.fetch === 'function') {
          return gsiSession.fetch(url, init);
        }
        const cookies = await gsiSession.cookies.get({ url });
        const headers = {
          ...(init.headers || {}),
          Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
        };
        return fetch(url, { ...init, headers });
      },
      getCsrfToken: async () => {
        const cookies = await gsiSession.cookies.get({ url: ORIGIN, name: 'csrftoken' });
        return cookies.length ? cookies[0].value : '';
      },
    });
  }
  return gsiClient;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: 'O-MAPメーカー',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// --- IPC ---

// 補助入力ファイルの選択（基盤地図情報 ZIP／XML、DEM XML）
ipcMain.handle('omap:select-input-files', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: '基盤地図情報・DEM ファイルを追加',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '基盤地図情報 / DEM（ZIP・XML）', extensions: ['zip', 'xml'] },
      { name: 'すべてのファイル', extensions: ['*'] },
    ],
  });
  if (result.canceled) return [];
  return result.filePaths.map((p) => ({ name: path.basename(p), path: p }));
});

// 矩形の情報（座標系・メッシュ一覧）。UI の常時表示用
ipcMain.handle('omap:rect-info', (_event, rect) => {
  const refLat = (rect.south + rect.north) / 2;
  const refLon = (rect.west + rect.east) / 2;
  const zone = recommendZone(refLat, refLon);
  return {
    zone,
    epsg: epsgOfZone(zone),
    mesh2: meshCodesForRect(rect.south, rect.west, rect.north, rect.east, 2),
    mesh3Count: meshCodesForRect(rect.south, rect.west, rect.north, rect.east, 3).length,
  };
});

// 地理院ダウンロードサービスのログイン状態
ipcMain.handle('omap:gsi-login-state', async () => {
  try {
    return await getGsiClient().getLoginState();
  } catch (e) {
    return { login: false, error: e.message };
  }
});

// 公式ログインページを専用ウィンドウで開く。利用者本人が ID／パスワードを
// 入力し、認証後に blank ページ（「ログインしました」）へ遷移したら
// ウィンドウを閉じてログイン状態を返す。アプリ側はパスワードに触れない。
ipcMain.handle('omap:gsi-login', async (event) => {
  const client = getGsiClient(); // セッションを先に用意する
  const parent = BrowserWindow.fromWebContents(event.sender);
  const loginWin = new BrowserWindow({
    width: 1020,
    height: 780,
    parent: parent || undefined,
    title: '国土地理院 ログイン（公式ページ）',
    webPreferences: {
      session: gsiSession,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  loginWin.removeMenu();
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const onNavigate = (_e, url) => {
      if (url.startsWith(BLANK_PAGE_URL)) {
        // 認証完了ページに着いたら少し置いて閉じる（完了表示を読めるように）
        setTimeout(() => {
          if (!loginWin.isDestroyed()) loginWin.close();
          finish();
        }, 800);
      }
    };
    loginWin.webContents.on('did-navigate', onNavigate);
    loginWin.webContents.on('did-redirect-navigation', onNavigate);
    loginWin.on('closed', finish);
    loginWin.loadURL(LOGIN_PAGE_URL).catch(() => {});
  });
  try {
    return await client.getLoginState();
  } catch (e) {
    return { login: false, error: e.message };
  }
});

// .omap 生成。進捗は omap:progress で随時送る
ipcMain.handle('omap:generate', async (event, request) => {
  const inputFiles = [];
  for (const f of request.inputFiles || []) {
    inputFiles.push({ name: f.name, data: await fs.promises.readFile(f.path) });
  }
  const { xml, report } = await generateFromRect(
    {
      rect: request.rect,
      scale: request.scale,
      contourInterval: request.contourInterval,
      demType: request.demType || undefined,
      zone: request.zone || undefined,
      inputFiles,
      // ログイン済みなら基本項目・DEM を自動取得する（未ログイン時は
      // パイプライン側が警告を出してスキップする）
      gsiDownload: { client: getGsiClient() },
    },
    (p) => event.sender.send('omap:progress', p),
  );
  lastGenerated = { xml, report };
  return report;
});

// 保存ダイアログで .omap を書き出す
ipcMain.handle('omap:save', async (event, suggestedName) => {
  if (!lastGenerated) return { saved: false, reason: '生成済みの .omap がありません' };
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: '.omap を保存',
    defaultPath: suggestedName || 'map.omap',
    filters: [{ name: 'OpenOrienteering Mapper 地図', extensions: ['omap'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false, reason: 'cancelled' };
  await fs.promises.writeFile(result.filePath, lastGenerated.xml, 'utf8');
  return { saved: true, path: result.filePath };
});
