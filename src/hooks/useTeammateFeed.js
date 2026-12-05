// Item 66: what reaches a teammate's chat without you asking (kept out of App.jsx, which has a line
// budget). It loads the teammates, takes check-in results from each teammate's inbox (electron/
// teammate-checkins.js) into its chat with an unread mark, clears the mark when you open the chat,
// and after a teammate's turn applies its ```memory block and shows "Memory updated: …".
import { useEffect, useCallback, useMemo, useRef } from 'react';
import { addCheckins, applyTurnMemory, lastAssistantText } from '../utils/teammateInbox.js';

export { CheckinTag, MemoryNote } from '../components/teammates/TeammateMessageMeta.jsx';

/**
 * o: { teammates, setTeammates, teammatesRef, convs, convsRef, setConvs, activeId, activeIdRef,
 *      panel, ensureTeammateConv, setNotice, uid }
 */
export function useTeammateFeed(o) {
  const ref = useRef(o);
  ref.current = o;

  // The roster, read again whenever the page changes (a teammate may have been added elsewhere).
  useEffect(() => {
    let alive = true;
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (api && api.teammatesList) api.teammatesList().then((r) => { if (alive && r && r.ok) ref.current.setTeammates(r.teammates || []); }).catch(() => {});
    return () => { alive = false; };
  }, [o.panel]);

  // A check-in's result lands in the teammate's chat as its message; the chat is marked unread
  // unless you are in it.
  const deliverCheckins = useCallback(async (teammateId) => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (!api || !api.teammatesTakeInbox) return;
    const c = ref.current;
    let t = (c.teammatesRef.current || []).find((x) => x.id === teammateId);
    if (!t) {
      try { const l = await api.teammatesList(); if (l && l.ok) { c.setTeammates(l.teammates || []); t = (l.teammates || []).find((x) => x.id === teammateId); } } catch (_) {}
    }
    if (!t) return;
    let r = null;
    try { r = await api.teammatesTakeInbox(teammateId); } catch (_) { return; }
    const items = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
    if (!items.length) return;
    const cur = ref.current;
    const { id } = cur.ensureTeammateConv(t);
    const viewing = cur.activeIdRef.current === id && cur.panel === 'chats';
    cur.setConvs((cs) => addCheckins(cs, id, items, { unread: !viewing, makeId: () => cur.uid() }));
    const last = items[items.length - 1];
    if (!viewing && cur.setNotice) cur.setNotice(`${t.name} checked in${last && last.line ? `: ${String(last.line).slice(0, 120)}` : '.'}`);
  }, []);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (!api || !api.onEvent) return undefined;
    return api.onEvent((evt) => {
      if (evt && evt.type === 'teammate-changed' && evt.kind === 'checkin' && evt.teammateId) deliverCheckins(String(evt.teammateId));
    });
  }, [deliverCheckins]);

  // Check-ins that ran while no window was open wait in the inbox: take them once the teammates load.
  const swept = useRef(false);
  useEffect(() => {
    if (swept.current || !(o.teammates || []).length) return;
    swept.current = true;
    for (const t of o.teammates) deliverCheckins(t.id);
  }, [o.teammates, deliverCheckins]);

  // Opening a teammate's chat reads its new check-ins.
  useEffect(() => {
    if (o.panel !== 'chats' || !o.activeId) return;
    const c = (o.convs || []).find((x) => x && x.id === o.activeId);
    if (c && c.unread && c.teammateId) ref.current.setConvs((cs) => cs.map((x) => (x && x.id === o.activeId ? { ...x, unread: false } : x)));
  }, [o.activeId, o.panel, o.convs]);

  const unreadIds = useMemo(() => new Set((o.teammates || []).filter((t) => t.convId && (o.convs || []).some((c) => c && c.id === t.convId && c.unread)).map((t) => t.id)), [o.teammates, o.convs]);

  // After a teammate's own turn: it may have changed its memory (teammate_remember, or a ```memory
  // block that main applies now). The block leaves the reply and "Memory updated: …" shows under it.
  const afterTurn = useCallback((t, convId, startedAt, convs) => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (!t || !api || !api.teammatesTurnDone) return;
    const text = lastAssistantText((convs || []).find((c) => c && c.id === convId));
    try { api.teammatesTurnDone(t.id, { since: startedAt || Date.now(), text }).then((res) => { if (res && res.ok) ref.current.setConvs((all) => applyTurnMemory(all, convId, res)); }).catch(() => {}); } catch (_) {}
  }, []);

  return { unreadIds, afterTurn, deliverCheckins };
}
