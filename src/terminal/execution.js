import { closePosition } from '../engine.js';
import { applyPendingRisk, fillEntry } from '../positions.js';
import { momentumScheduledExit } from '../momentum/variants.js';
import { atr } from '../indicators.js';
import { tradingSession } from '../market.js';
import { modeOf, paperHalted } from '../live/execution-control.js';
import { tradeAlert, recordAlert } from '../live/alerts.js';
import { paperCapitalHooks } from '../capital/paper.js';
import { availableInputs, ruleValue } from './strategy.js';

export const QUOTE_MAX_AGE = 15_000;

export const executionTime = quote => Math.max(quote?.at ?? NaN, quote?.bidAt ?? 0, quote?.askAt ?? 0);

export function quoteIsFresh(quote, now) {
  return Number.isFinite(quote?.at) && executionTime(quote) <= now && now - quote.at <= QUOTE_MAX_AGE &&
    Number.isFinite(quote.bid) && Number.isFinite(quote.ask) && quote.bid > 0 && quote.ask >= quote.bid;
}

export function observeCustomExit(position, archive, bar, observedAt) {
  const { definition, requirements } = position.setup.custom;
  if (bar.end <= position.entry.at) return;
  const inputs = availableInputs(archive, requirements, observedAt, position.frame, bar.end);
  const own = inputs[position.frame];
  if (own) {
    position.quoteATR = atr(own.bars).at(-1);
    position.ruleStatus = 'Condizioni di uscita in valutazione';
  }
  if (Object.keys(requirements).some(frame => !inputs[frame])) {
    position.ruleStatus = 'Contesto di uscita non disponibile · stop e target restano gestiti al prezzo osservato';
    return;
  }
  const value = ruleValue(definition.exit[position.direction > 0 ? 'buy' : 'sell'], inputs);
  position.ruleStatus = value === true ? 'Regola di uscita soddisfatta · in attesa di quotazione' : value === false ?
    'Regola di uscita non soddisfatta · protezioni attive' : 'Dati della regola di uscita insufficienti';
  if (value === true) position.exitIntent ??= { reason:'REGOLA_STRATEGIA', observedAt, reference:bar.c };
}

export function processTerminalQuote(root, instrument, quote, fx, now, { ready = false, reliable } = {}) {
  const position = root.positions[instrument.id];
  if (position?.setup?.executionMode !== 'quote') return false;
  const paper = root.paperCapital;
  const spec = paper?.settings.brokers[instrument.id];
  const pending = position.status === 'pending';
  if (pending && (now >= position.setup.expiresAt || !root.config.enabled || !root.terminal?.active ||
      root.monitoring?.paused || paperHalted(root) || modeOf(root) !== 'paper' || !paper?.enabled)) {
    cancel('Ingresso paper scaduto o sospeso');
    return true;
  }
  const tickAt = executionTime(quote);
  if (!instrument.brokerSource || !instrument.brokerCalendar || !spec || !quoteIsFresh(quote, now) ||
      !tradingSession(instrument, quote.at) || !tradingSession(instrument, now) ||
      quote.at <= position.signalAt || tickAt <= (position.lastQuoteAt ?? position.signalAt)) return false;
  if (pending && (!ready || tickAt >= position.setup.expiresAt)) return false;
  const mid = (quote.bid + quote.ask) / 2;
  const spreadPrice = quote.ask - quote.bid;
  const conversion = instrument.quoteCurrency === 'EUR' ? 1 :
    Number.isFinite(fx?.at) && fx.at <= tickAt && tickAt - fx.at <= QUOTE_MAX_AGE &&
    Number.isFinite(fx.rate) && fx.rate > 0 ? fx.rate : spec.quoteToEur;
  const bar = { t: tickAt, end: tickAt, o: mid, h: mid, l: mid, c: mid, spreadPrice,
    quoteExit: position.direction > 0 ? quote.bid : quote.ask, quoteToEur: conversion,
    spreadTicks: spreadPrice / spec.tickSize };
  const hooks = paperCapitalHooks(root, null, position.frame, null, reliable);
  position.lastQuoteAt = tickAt;
  position.markQuote = { at: tickAt, price: bar.quoteExit };
  if (pending) {
    const offer = position.direction > 0 ? quote.ask : quote.bid;
    const plan = position.risk;
    const ticks = offer / spec.tickSize + position.direction * spec.slippageTicks;
    const costed = (position.direction > 0 ? Math.ceil(ticks - 1e-9) : Math.floor(ticks + 1e-9)) * spec.tickSize;
    const tradable = position.direction * (costed - plan.stop) > 0 &&
      position.direction * (plan.target - costed) > 0 &&
      Math.abs(plan.target - costed) / Math.abs(costed - plan.stop) >= plan.minimumRR;
    if (!tradable || position.direction * (bar.quoteExit - plan.stop) <= 0) {
      cancel('Prezzo Bid/Ask o rapporto rischio/rendimento incompatibile');
      return true;
    }
    fillEntry(position, bar);
    if (position.status === 'open') hooks.onFill?.(position, bar, now);
    if (position.status !== 'open' || position.capitalStatus !== 'allocated') {
      cancel(position.capitalReason ?? position.cancelReason ?? 'Allocazione paper non approvata');
      return true;
    }
    recordAlert(root, { id: position.id + '|entry', positionId: position.id, types:['entry'], at:now,
      instrument:position.instrument, direction:position.direction > 0 ? 'BUY' : 'SELL', frame:position.frame, strategy:position.setup.name,
      reference:position.capitalPlan.entryPrice, stop:position.stop, target:position.target,
      risk:position.capitalPlan.initialRisk, reason:'Ingresso virtuale su Bid/Ask osservati' });
    return true;
  }
  const evaluateExit = () => {
    applyPendingRisk(position, bar, 1);
    const side = position.direction;
    if (side * (bar.quoteExit - position.stop) <= 0) return { price:mid, reason:'STOP', at:tickAt };
    if (side * (bar.quoteExit - position.target) >= 0) return { price:position.target + side * spreadPrice / 2, reason:'TARGET', at:tickAt };
    if (position.exitIntent && quote.at >= position.exitIntent.observedAt) {
      return { price:mid, reason:position.exitIntent.reason, at:tickAt };
    }
    const scheduled = momentumScheduledExit(position, bar);
    return scheduled ? { price:mid, reason:scheduled, at:tickAt } : null;
  };
  const exit = position.profit ? hooks.manageProfit(position, bar, now, {
    evaluateExit, decisionDelay:1, reliable:true
  }) : evaluateExit();
  if (exit) {
    closePosition(root, position, bar, now, exit);
    hooks.onPositionClosed(position, bar, now);
    const signal = root.signals.at(-1);
    if (Number.isFinite(position.capitalResult?.exitPrice)) signal.execution = position.capitalResult.exitPrice;
    tradeAlert(root, signal, position);
  } else hooks.onPositionMark(position, bar, now);
  return true;

  function cancel(reason) {
    position.status = 'cancelled';
    position.cancelReason = reason;
    position.entry = null;
    root.operations.push(position);
    delete root.positions[instrument.id];
    recordAlert(root, { id:position.id + '|invalidated', positionId:position.id, types:['invalidated'], at:now,
      instrument:position.instrument, direction:position.direction > 0 ? 'BUY' : 'SELL', frame:position.frame,
      strategy:position.setup.name, reference:position.reference, reason });
  }
}
