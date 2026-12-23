/** Entry point: connects the server (WebSocket), the animation (Player), the view and the controls. */
import type { ClientMessage, NowPlaying, PatternErrorInfo, ServerMessage } from '../engine/index.js';
import { forgetToken, isDenied, readToken } from './access.js';
import { Editor } from './editor.js';
import { Player } from './player.js';
import { playbackKey } from './protocol.js';
import { WallRenderer } from './renderer.js';
import { UI } from './ui.js';

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
/** Without a valid token only a restart of the server with other settings can help. */
const RETRY_DENIED_MS = 60_000;

let token = readToken();

function socketUrl(): string {
  const url = new URL('/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (token) url.searchParams.set('token', token);
  return url.href;
}

let socket: WebSocket | null = null;
let failures = 0;
/** The server refused the last attempt because of the token. */
let denied = false;
let retryTimer = 0;
let state: NowPlaying | null = null;
/** An error that could not be reported because the connection was down. */
let unsent: { key: string; message: ClientMessage } | null = null;

function send(message: ClientMessage): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

let renderer: WallRenderer | null = null;
let editor: Editor | null = null;
const ui = new UI({ send, resetView: () => renderer?.resetView() });

try {
  renderer = new WallRenderer(document.getElementById('view')!);
  editor = new Editor(renderer, {
    commit: (panels) => send({ type: 'setPanels', panels }),
    toast: (message) => ui.toast(message),
    changed: () => ui.showEditor(),
  });
  ui.setEditor(editor);
} catch (e) {
  console.error(e);
  ui.showFatal('The wall cannot be drawn: this browser does not provide a 2D canvas.');
}

const player = new Player({
  onFrame: (frame) => renderer?.setFrame(frame),
  onError: (key: string, revision: number, error: PatternErrorInfo) => {
    const message: ClientMessage = { type: 'patternError', revision, error };
    unsent = send(message) ? null : { key, message };
    ui.setError(key, error);
  },
  onBroken: (message) => ui.showFatal(message),
});

function receiveState(next: NowPlaying): void {
  // The same objects as long as nothing has changed, so that the wall is not fitted into view again.
  const before = state?.layout.panels;
  if (before && JSON.stringify(before) === JSON.stringify(next.layout.panels)) next.layout.panels = before;
  state = next;
  renderer?.setLayout(state.layout.panels);
  editor?.sync(state.layout.panels);
  ui.setState(state);
  player.setState(state);
  if (unsent && (unsent.key !== playbackKey(state) || send(unsent.message))) unsent = null;
}

function receive(message: ServerMessage): void {
  switch (message.type) {
    case 'patterns':
      ui.setPatterns(message.patterns);
      break;
    case 'layouts':
      ui.setLayouts(message.layouts);
      break;
    case 'state':
      receiveState(message.state);
      break;
    case 'error':
      editor?.rejected();
      ui.toast(message.message);
      break;
  }
}

function connect(): void {
  clearTimeout(retryTimer);
  if (!denied) ui.setStatus(failures === 0 ? 'connecting' : 'offline');
  const ws = new WebSocket(socketUrl());
  socket = ws;
  ws.onopen = () => {
    denied = false;
    ui.setStatus('online');
  };
  ws.onmessage = ({ data }) => {
    // Only now is it certain that the server accepted the connection.
    failures = 0;
    let message: ServerMessage;
    try {
      message = JSON.parse(data);
    } catch {
      console.error('Ignored a malformed message from the server');
      return;
    }
    receive(message);
  };
  ws.onclose = async () => {
    if (!denied) ui.setStatus('offline');
    const refused = await isDenied(token);
    // Another attempt may have been started in the meantime.
    if (socket !== ws) return;
    denied = refused;
    if (denied) {
      forgetToken();
      token = null;
    }
    ui.setStatus(denied ? 'denied' : 'offline');
    const delay = denied ? RETRY_DENIED_MS : Math.min(RETRY_MIN_MS * 2 ** failures++, RETRY_MAX_MS);
    // Spread out, so that several open viewers do not reconnect at the same moment.
    retryTimer = window.setTimeout(connect, delay * (0.8 + Math.random() * 0.4));
  };
}

/** Skips the rest of the waiting time when the page or the network comes back. */
function retryNow(): void {
  if (!document.hidden && socket?.readyState === WebSocket.CLOSED) connect();
}
window.addEventListener('online', retryNow);
document.addEventListener('visibilitychange', retryNow);

connect();
