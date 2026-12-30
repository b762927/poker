'use strict';
// Keep one audio element so a user gesture unlocks both tracks on mobile.
function tableMusic(button) {
  const player = new Audio();
  player.loop = true;
  player.volume = .25;
  const ducking = new Set();
  let enabled = localStorage.getItem('pokerMusic') !== 'off';
  let active = false, track = '', generation = 0;
  function label() {
    button.textContent = player.paused ? '♫ 音乐' : '♫ 暂停';
    button.title = track === 'bg-raise.mp3' ? '冉昕霖 · 欢乐斗地主背景音乐' : 'MC愿愿 · 斗地主背景音乐';
  }
  function play() {
    if (!enabled || !active || !player.paused) return;
    const id = ++generation;
    player.play().catch(() => {
      if (id === generation) label();
    });
  }
  player.onplay = player.onpause = label;
  button.onclick = () => {
    enabled = player.paused;
    localStorage.setItem('pokerMusic', enabled ? 'on' : 'off');
    if (enabled) play();
    else player.pause();
    label();
  };
  document.addEventListener('click', e => {
    if (!button.contains(e.target)) play();
  });
  return {
    duck(activeVoice, reason='voice') {
      if(activeVoice) ducking.add(reason);
      else ducking.delete(reason);
      player.volume = ducking.size ? .07 : .25;
    },
    sync(raised) {
      const next = raised ? 'bg-raise.mp3' : 'bg-default.mp3';
      if (active && track === next) return;
      active = true;
      if (next !== track) {
        track = next;
        player.src = track;
      }
      label();
      play();
    },
    stop() {
      active = false;
      player.pause();
    }
  };
}
