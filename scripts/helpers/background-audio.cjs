// Adapts existing isolated media fixtures to BackgroundAudioManager's auto-playing src.
// Production never imports this file and these fixtures never open a socket.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const players = new WeakMap();
function install(wx) {
  if (wx.getBackgroundAudioManager) return;
  let audio;
  wx.getBackgroundAudioManager = () => {
    if (audio) return audio;
    audio = wx.createInnerAudioContext();
    const events = {};
    ['Play', 'Pause', 'Stop', 'Waiting', 'TimeUpdate', 'Canplay', 'Ended', 'Error'].forEach((name) => {
      const original = audio['on' + name];
      audio['on' + name] = (fn) => { events[name] = fn; if (original) original.call(audio, fn); };
    });
    ['play', 'pause', 'stop'].forEach((name) => {
      const original = audio[name];
      audio[name] = (...args) => {
        audio.paused = name !== 'play';
        if (original) original.apply(audio, args);
        const event = name[0].toUpperCase() + name.slice(1);
        if (events[event]) events[event]();
      };
    });
    if (!audio.seek) audio.seek = (seconds) => { audio.currentTime = seconds; };
    let src = audio.src || '';
    Object.defineProperty(audio, 'src', { configurable: true, get: () => src, set(value) {
      src = value; audio.currentTime = Number(audio.startTime) || 0;
      if (events.Canplay) events.Canplay();
      audio.play();
    } });
    return audio;
  };
}
function loadPlayer(wx, options = {}) {
  if (players.has(wx)) return players.get(wx);
  install(wx);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../utils/audio-player.js'), 'utf8'), {
    module, exports: module.exports, wx,
    getApp: options.getApp || (() => ({ globalData: { auth: {} } })),
    setTimeout: options.setTimeout || (() => 1), clearTimeout: options.clearTimeout || (() => {}), Date, console
  }, { filename: 'utils/audio-player.js' });
  players.set(wx, module.exports);
  return module.exports;
}
module.exports = { loadPlayer, install };
