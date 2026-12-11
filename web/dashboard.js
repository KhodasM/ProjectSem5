import { Plot3D } from './app.js';
import { OrientationView } from './orientation-view.js';
import { niceDomain, sampleAtTime, isRecordingGap } from './plot-math.js';

const ACCELERATION = ['ax', 'ay', 'az'];
const GYRO = ['wx', 'wy', 'wz'];
const COLORS = [0x16866c, 0x4b7fe0, 0xe99851];
const REQUIRED = ['time_us', 'pack_num', 'segment', ...ACCELERATION, ...GYRO];
const element = id => document.getElementById(id);
const formats = new Map();
function number(value, digits = 2) {
  if (!formats.has(digits)) formats.set(digits, new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }));
  return formats.get(digits).format(value);
}

async function getJSON(url, signal) {
  const response = await fetch(url, { cache: 'no-store', signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Не удалось прочитать данные.');
  return payload;
}

async function main() {
  const { recordings } = await getJSON('/api/recordings');
  const recording = recordings.find(item => item.id === 'data_extended');
  if (!recording) throw new Error('В базе нет расширенной записи MPU.');
  let rows = [];
  let plots = [];
  let playing = false;
  let selectedIndex = -2;
  let playhead = 0;
  let windowStart = 0;
  let windowEnd = 0;
  let requestVersion = 0;
  let controller;
  const orientation = new OrientationView(element('plot-orientation'));
  const slider = element('time-slider');
  const windowSlider = element('window-start');
  const lengthSelect = element('window-length');
  const visibilityObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const plot = entry.target === orientation.container ? orientation : plots.find(item => item.container === entry.target);
      if (plot) { plot.inView = entry.isIntersecting; plot.dirty = true; }
    }
  });

  function setPlaying(value) {
    playing = value;
    element('play').setAttribute('aria-label', value ? 'Приостановить воспроизведение' : 'Воспроизвести окно');
    element('play-icon').setAttribute('d', value ? 'M7 5h4v14H7zm7 0h4v14h-4z' : 'm9 5 11 7-11 7z');
  }

  function setTime(timeUs) {
    playhead = Math.max(windowStart, Math.min(windowEnd, timeUs));
    let index = sampleAtTime(rows, playhead);
    const row = rows[index];
    const inGap = !row || playhead < row.time_us || playhead > rows.at(-1).time_us
      || isRecordingGap(recording.gaps, playhead);
    if (inGap) index = -1;
    slider.value = playhead;
    slider.style.setProperty('--progress', `${(playhead - windowStart) / Math.max(1, windowEnd - windowStart) * 100}%`);
    element('current-time').textContent = `${number(playhead / 1e6, 3)} / ${number(recording.duration_us / 1e6, 3)} с`;
    orientation.setTime(row, rows[index + 1], playhead, !inGap);
    if (index === selectedIndex) return;
    selectedIndex = index;
    plots.forEach(plot => plot.setIndex(index));
    const values = keys => index < 0 ? '—' : keys.map(key => number(row[key], 4)).join(' / ');
    element('current-x').textContent = index < 0 ? '—' : number(row.ax, 3);
    element('current-y').textContent = index < 0 ? '—' : number(row.ay, 3);
    element('current-z').textContent = index < 0 ? '—' : number(row.az, 3);
    element('current-acceleration').textContent = index < 0 ? '—' : number(Math.hypot(row.ax, row.ay, row.az), 3);
    element('value-acc-vector').textContent = `${values(ACCELERATION)} g`;
    element('value-gyro-vector').textContent = `${values(GYRO)} °/с`;
    element('value-acceleration').textContent = `${values(ACCELERATION)} g`;
    element('value-gyro').textContent = `${values(GYRO)} °/с`;
    element('sample-info').textContent = index < 0 ? 'Нет пакетов в этот момент'
      : `Пакет ${number(row.pack_num, 0)} · t = ${number(row.time_us / 1e6, 6)} с`;
  }

  function makePlots() {
    const segments = rows.map(row => row.segment);
    const fractions = rows.map(row => (row.time_us - windowStart) / Math.max(1, windowEnd - windowStart));
    const domain = keys => niceDomain(rows.flatMap(row => keys.map(key => row[key])));
    const select = index => { setPlaying(false); setTime(rows[index].time_us); };
    function make(id, axes, equalScale = false) {
      const plot = new Plot3D(element(`plot-${id}`), axes, { equalScale, onSelect: select });
      plots.push(plot);
      visibilityObserver.observe(plot.container);
      return plot;
    }
    for (const [id, keys, unit] of [['acc-vector', ACCELERATION, 'g'], ['gyro-vector', GYRO, '°/с']]) {
      const plot = make(id, keys.map((key, i) => ({ label: `${['X', 'Y', 'Z'][i]}, ${unit}`, domain: domain([key]) })), true);
      plot.addCurve(rows.map(row => keys.map(key => row[key])), { gradient: true, segments, fractions });
    }
    for (const [id, keys, label] of [['acceleration', ACCELERATION, 'a, g'], ['gyro', GYRO, 'ω, °/с']]) {
      const plot = make(id, [
        { label: 'Время, с', domain: [windowStart / 1e6, Math.max(windowStart / 1e6 + 0.001, windowEnd / 1e6)] },
        { label, domain: domain(keys) },
        { label: 'Канал', domain: [0, 2], categories: ['X', 'Y', 'Z'] },
      ]);
      keys.forEach((key, channel) => plot.addCurve(
        rows.map(row => [row.time_us / 1e6, row[key], channel]),
        { color: COLORS[channel], segments, fractions },
      ));
    }
  }

  async function loadWindow() {
    const version = ++requestVersion;
    controller?.abort();
    controller = new AbortController();
    setPlaying(false);
    orientation.setTime(null, null, 0, false);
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
    const status = element('status');
    status.classList.remove('error');
    status.hidden = false;
    status.textContent = 'Загружаем выбранное окно…';
    element('play').disabled = slider.disabled = true;
    try {
      const query = new URLSearchParams({ recording: recording.id, start_us: windowStart, end_us: windowEnd, max_points: 6000, include_orientation: 1 });
      const payload = await getJSON(`/api/measurements?${query}`, controller.signal);
      if (version !== requestVersion) return;
      rows = payload.measurements;
      if (!Array.isArray(rows) || rows.some((row, i) => REQUIRED.some(key => !Number.isFinite(row[key]))
        || (i > 0 && row.time_us <= rows[i - 1].time_us))) throw new Error('Неверный формат измерений.');
      visibilityObserver.disconnect();
      plots.forEach(plot => plot.dispose());
      plots = [];
      if (rows.length) makePlots();
      visibilityObserver.observe(orientation.container);
      slider.min = windowStart;
      slider.max = windowEnd;
      selectedIndex = -2;
      setTime(windowStart);
      element('play').disabled = slider.disabled = rows.length === 0;
      status.hidden = rows.length > 0;
      if (!rows.length) status.textContent = 'В этом окне нет сохранённых пакетов. Выберите следующее окно или сдвиньте его начало.';
    } catch (error) {
      if (error.name === 'AbortError' || version !== requestVersion) return;
      status.hidden = false;
      status.classList.add('error');
      status.textContent = error.message;
    }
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
  await loadWindow();
  let previous = performance.now();
  let animationFrame;
  function animate(now) {
    const delta = Math.min(now - previous, 100);
    previous = now;
    if (playing) {
      setTime(playhead + delta * 1000 * Number(element('speed').value));
      if (playhead >= windowEnd) setPlaying(false);
    }
    plots.forEach(plot => plot.render());
    orientation.render();
    animationFrame = requestAnimationFrame(animate);
  }
  animationFrame = requestAnimationFrame(animate);
  addEventListener('pagehide', event => {
    setPlaying(false);
    if (event.persisted) return;
    controller?.abort();
    cancelAnimationFrame(animationFrame);
    visibilityObserver.disconnect();
    plots.forEach(plot => plot.dispose());
    orientation.dispose();
  });
}

main().catch(error => {
  console.error(error);
  const status = element('status');
  status.hidden = false;
  status.classList.add('error');
  status.textContent = `Не удалось построить графики. ${error.message}`;
});
