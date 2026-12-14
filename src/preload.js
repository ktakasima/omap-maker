'use strict';
/**
 * レンダラ（index.html）へ公開する最小 API。
 * ファイル選択・生成・保存はいずれもメインプロセス側で実行し、
 * レンダラからはパスと矩形・設定だけを渡す。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omapMaker', {
  /** 補助入力ファイル（ZIP/XML）を選択する。戻り値: [{name, path}] */
  selectInputFiles: () => ipcRenderer.invoke('omap:select-input-files'),
  /** 矩形の情報（座標系・必要メッシュ）を計算する */
  rectInfo: (rect) => ipcRenderer.invoke('omap:rect-info', rect),
  /** 地理院ダウンロードサービスのログイン状態 {login, userId?} */
  gsiLoginState: () => ipcRenderer.invoke('omap:gsi-login-state'),
  /** 公式ログインページを専用ウィンドウで開く（本人が入力する） */
  gsiLogin: () => ipcRenderer.invoke('omap:gsi-login'),
  /** .omap を生成する。戻り値: レポート（xml 本体はメイン側に保持） */
  generate: (request) => ipcRenderer.invoke('omap:generate', request),
  /** 直前に生成した .omap を保存ダイアログで保存する */
  saveOmap: (suggestedName) => ipcRenderer.invoke('omap:save', suggestedName),
  /** 進捗通知を受け取る */
  onProgress: (cb) => {
    ipcRenderer.on('omap:progress', (_event, payload) => cb(payload));
  },
});
