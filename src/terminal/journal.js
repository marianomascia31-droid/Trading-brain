import { dayKey } from '../capital/daily.js';
import { performance } from '../simulation/performance.js';

const DAY = 86_400_000;
const MINUTE = 60_000;
const equityOf = book => book.balance + Object.values(book.open).reduce((sum, trade) => sum + (trade.markNet ?? 0), 0);

export function sampleJournal(root, now, reliable = () => true) {
  const book = root.paperCapital?.book;
  if (!book || !Number.isFinite(now) || Object.values(book.open).some(trade => !reliable(trade))) return;
  const journal = (root.terminal ??= {}).journal ??= { points: [], peak: book.initial, drawdown: 0 };
  const last = journal.points.at(-1), capital = equityOf(book);
  if (!Number.isFinite(capital) || last?.at > now || last?.capital === capital && last?.balance === book.balance) return;
  journal.peak = Math.max(journal.peak, capital);
  journal.drawdown = Math.max(journal.drawdown, (journal.peak - capital) / journal.peak * 100);
  const point = { at: now, capital, balance: book.balance };
  if (last && last.balance === book.balance && Math.floor(last.at / MINUTE) === Math.floor(now / MINUTE)) journal.points[journal.points.length - 1] = point;
  else journal.points.push(point);
  if (journal.points.length > 5000) journal.points.splice(0, journal.points.length - 5000);
}

export function terminalJournal(root, now, reliable = () => true) {
  const book = root.paperCapital?.book;
  if (!book) return null;
  const equity = equityOf(book);
  const points = root.terminal?.journal?.points ?? [];
  const trades = book.trades.filter(trade => Number.isFinite(trade.net)).slice().sort((a,b) => a.exitAt - b.exitAt);
  const floating = equity - book.balance;
  const estimated = Object.values(book.open).some(trade => !reliable(trade));
  const stats = performance(book.initial, points, trades, Object.keys(book.open).length);
  const groups = {};
  for (const [title, key] of Object.entries({ Strategia:'strategy', Strumento:'instrument', Timeframe:'frame', Direzione:'direction' })) {
    const rows = new Map();
    for (const trade of trades) {
      const field = trade[key] ?? '—';
      const label = key === 'direction' ? field === 1 ? 'BUY' : field === -1 ? 'SELL' : '—' : field;
      const row = rows.get(label) ?? { label, count:0, net:0 };
      row.count++; row.net += trade.net; rows.set(label, row);
    }
    groups[title] = [...rows.values()];
  }
  const today = dayKey(now);
  const date = Date.parse(today + 'T00:00:00Z');
  const monday = new Date(date - ((new Date(date).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0,10);
  const days = Object.values(book.days).filter(row => row.day <= today);
  return { ...stats, initial: book.initial, equity, balance: book.balance, floating, estimated, realized:book.balance-book.initial,
    today:days.find(row => row.day === today)?.net ?? 0,
    week:days.filter(row => row.day >= monday).reduce((sum, row) => sum + row.net, 0),
    month:days.filter(row => row.day.startsWith(today.slice(0,7))).reduce((sum, row) => sum + row.net, 0),
    maxDrawdownPercent: Math.max(stats.maxDrawdownPercent, root.terminal?.journal?.drawdown ?? 0),
    points, groups, trades };
}

const normalize = symbol => String(symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function linkDemoSignal(root, { position, account, signalId, brokerName, verifiedAt }) {
  const signal = root.signals.find(row => row.id === signalId);
  const id = position.brokerPositionId ?? position.id;
  const opened = position.openedAt;
  // Closed executions without an independently known position opening time cannot establish this link.
  if (!Number.isSafeInteger(account) || account <= 0 || !Number.isSafeInteger(id) || id <= 0 ||
      !signal || !['BUY','SELL'].includes(signal.type) || signal.type !== position.side ||
      !brokerName || normalize(position.symbol) !== normalize(brokerName) ||
      !Number.isFinite(opened) || !Number.isFinite(signal.observedAt) || opened < signal.observedAt ||
      opened > (signal.manual?.expiresAt ?? signal.observedAt + 5 * MINUTE) ||
      !Number.isFinite(verifiedAt) || verifiedAt < opened) {
    throw new Error('Dati incompatibili: controlla conto, simbolo broker, direzione e orario di entrata.');
  }
  const links = (root.terminal ??= {}).demoLinks ??= {};
  const key = account + ':' + id;
  if (links[key] && links[key].signalId !== signalId) throw new Error('La posizione è già associata a un altro segnale.');
  links[key] ??= { signalId, account, positionId: id, verifiedAt, symbol: position.symbol, side: position.side, openedAt: opened };
}
