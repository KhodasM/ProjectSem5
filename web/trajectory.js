import { TrajectoryView } from './trajectory-view.js';
import { sampleAtTime, isRecordingGap } from './plot-math.js';

const element = id => document.getElementById(id);
const formats = new Map();
function number(value, digits = 2) {
  if (!formats.has(digits)) formats.set(digits, new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }));
  return formats.get(digits).format(Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value);
}

async function getJSON(url, signal) {
  const response = await fetch(url, { cache: 'no-store', signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Не удалось прочитать данные MPU.');
  return payload;
}

async function main() {
  const { recordings } = await getJSON('/api/recordings');
  const recording = recordings.find(item => item.id === 'data_extended')
    || recordings.reduce((longest, item) => !longest || item.count > longest.count ? item : longest, null);
  if (!recording) throw new Error('В базе нет записи MPU для поворота ракетки.');
  const view = new TrajectoryView(element('plot-trajectory'));
  const slider = element('time-slider');
  const windowSlider = element('window-start');
  const lengthSelect = element('window-length');
  const status = element('status');
  let rows = [];
  let requestVersion = 0;
  let controller;
  let playing = false;
  let playhead = 0;
  let windowStart = 0;
  let windowEnd = 0;
  let ready = false;

  function setPlaying(value) {
    playing = value && ready;
    element('play').setAttribute('aria-label', playing ? 'Приостановить воспроизведение' : 'Начать воспроизведение');
    element('play-icon').setAttribute('d', playing ? 'M7 5h4v14H7zm7 0h4v14h-4z' : 'm9 5 11 7-11 7z');
  }

  function setTime(timeUs) {
    playhead = Math.max(windowStart, Math.min(windowEnd, timeUs));
    const index = sampleAtTime(rows, playhead);
    const row = rows[index];
    const available = Boolean(row && row.time_us <= playhead && playhead <= rows.at(-1).time_us
      && !isRecordingGap(recording.gaps, playhead) && row.orientation_valid);
    view.setTime(playhead, windowStart, row, rows[index + 1], available);
    slider.value = playhead;
    slider.style.setProperty('--progress', `${(playhead - windowStart) / Math.max(1, windowEnd - windowStart) * 100}%`);
    element('current-time').textContent = `${number(playhead / 1e6, 3)} / ${number(recording.duration_us / 1e6, 3)} с`;
  }

  async function loadWindow() {
    const version = ++requestVersion;
    controller?.abort();
    controller = new AbortController();
    setPlaying(false);
    ready = false;
    const length = lengthSelect.value === 'all' ? recording.duration_us : Number(lengthSelect.value) * 1e6;
    const maxStart = Math.max(0, recording.duration_us - length);
    windowStart = Math.round(Math.min(Number(windowSlider.value) * 1e6, maxStart));
    windowEnd = Math.min(recording.duration_us, windowStart + length);
    windowSlider.max = maxStart / 1e6;
    windowSlider.value = windowStart / 1e6;
    windowSlider.disabled = maxStart === 0;
    element('previous-window').disabled = windowStart === 0;
    element('next-window').disabled = windowEnd >= recording.duration_us;
    element('window-label').textContent = `${number(windowStart / 1e6)} – ${number(windowEnd / 1e6)} с`;
    status.hidden = true;
    status.classList.remove('error');
    status.textContent = '';
    element('play').disabled = slider.disabled = true;
    try {
      const query = new URLSearchParams({ recording: recording.id, start_us: windowStart, end_us: windowEnd, max_points: 6000, include_orientation: 1 });
      const payload = await getJSON(`/api/measurements?${query}`, controller.signal);
      if (version !== requestVersion) return;
      rows = payload.measurements;
      if (!Array.isArray(rows) || rows.some((row, i) => !Number.isFinite(row.time_us)
        || (i > 0 && row.time_us <= rows[i - 1].time_us))) throw new Error('Неверный формат измерений MPU.');
      slider.min = windowStart;
      slider.max = windowEnd;
      setTime(windowStart);
      ready = true;
      element('play').disabled = slider.disabled = windowEnd <= windowStart;
    } catch (error) {
      if (error.name === 'AbortError' || version !== requestVersion) return;
      status.hidden = false;
      status.classList.add('error');
      status.textContent = `Не удалось загрузить окно. ${error.message}`;
    }
    controller?.abort();
  }

  lengthSelect.addEventListener('change', loadWindow);
  windowSlider.addEventListener('change', loadWindow);
  windowSlider.addEventListener('input', () => {
    element('window-label').textContent = `Начало: ${number(Number(windowSlider.value))} с`;
  });
  for (const [id, direction] of [['previous-window', -1], ['next-window', 1]]) {
    element(id).addEventListener('click', () => {
      windowSlider.value = (windowStart + direction * (windowEnd - windowStart)) / 1e6;
      loadWindow();
    });
  }
  slider.addEventListener('input', () => { setPlaying(false); setTime(Number(slider.value)); });
  element('play').addEventListener('click', () => {
    if (!playing && playhead >= windowEnd) setTime(windowStart);
    setPlaying(!playing);
  });
  let previous = performance.now();
  let animationFrame;
  function animate(now) {
    const delta = Math.min(now - previous, 100);
    previous = now;
    if (playing) {
      setTime(playhead + delta * 1000 * Number(element('speed').value));
      if (playhead >= windowEnd) setPlaying(false);
    }
    view.render();
    animationFrame = requestAnimationFrame(animate);
  }
  animationFrame = requestAnimationFrame(animate);
  addEventListener('pagehide', event => {
    setPlaying(false);
    if (event.persisted) return;
    cancelAnimationFrame(animationFrame);
    view.dispose();
  });
  await loadWindow();
}

main().catch(error => {
  console.error(error);
  const status = element('status');
  status.hidden = false;
  status.classList.add('error');
  status.textContent = `Не удалось открыть траекторию. ${error.message}`;
});
