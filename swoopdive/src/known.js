'use strict';
/**
 * A known job starts without waiting: when a kept way fits the new order closely, its first steps are done while the AI is still being asked. Only steps that lead somewhere (an app is opened, a list or a
 * page is chosen, a search field gets the keyboard) and that can be gone back from; never one that sends, buys, deletes, closes, saves, answers a dialog or types a word of the user. Each one is looked up
 * by its name on the screen of now and judged by the same rules as always; on top of that the hands do not take a step in advance that would need anybody's yes (`known` in live-loop.js). At the first
 * difference it stops, and the AI hears what was done. Two differences, and that way is begun ahead no more.
 */
const { lasting } = require('./early'); const { asLines, likeIt } = require('./habits');
const plain = (t) => String(t || '').toLowerCase().normalize('NFKC'); const MOST = 6;

/** The words of an order, in their order: `free` are those that may be another one the next time, a number, what stands in quotation marks, and a name. A name is told by its capital letter, so in
 * a script without capitals only numbers and quoted words are free. The first word has its capital for another reason. */
function parts(task) {
  const out = []; const t = String(task || '').normalize('NFKC').trim(); let quoted = false; let first = true;
  for (const m of t.matchAll(/["“”„«»「」『』]|[\p{L}\p{N}][\p{L}\p{M}\p{N}'’._@/:+-]*/gu)) {
    if (/^["“”„«»「」『』]$/.test(m[0])) { quoted = /[“„«「『]/.test(m[0]) && !(m[0] === '“' && quoted) ? true : m[0] === '"' ? !quoted : false; continue; }
    const w = m[0].replace(/[._:/+-]+$/, ''); if (!w) continue; const free = quoted || /\p{N}/u.test(w) || /[@]|\.\p{L}{2,}/u.test(w) || (!first && /^\p{Lu}/u.test(w)); out.push({ w: plain(w), free }); first = false;
  } return out;
}
/** The same order but for names and numbers? → the words of the old one that are not in the new one, or null. */
function differs(task, old) {
  const a = parts(task); const b = parts(old); const fix = (l) => l.filter((x) => !x.free).map((x) => x.w); const [x, y] = [fix(a), fix(b)]; const wide = (l) => l.join('').length >= (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(l.join('')) ? 4 : 8);
  if (x.join(' ') !== y.join(' ') || !wide(x) || (x.length < 2 && !/[\u3040-\u30ff\u3400-\u9fff]/.test(x.join('')))) return null; const now = new Set(a.map((p) => p.w)); return b.filter((p) => p.free && !now.has(p.w)).map((p) => p.w);
}

const KEYS = /^(?:cmd|command|meta|ctrl|control|primary)\+(?:[lft]|shift\+f)$/i; const BAR = /^(?:cmd|command|meta|ctrl|control|primary)\+l$/i;
/** Words on a button that ends, keeps, answers or begins something, in the languages people use: that is for the AI to press. Besides these, everything that `gate.js` knows as sending, paying, deleting, signing in. */
const ENDS = new RegExp(`(?<![\\p{L}\\p{M}])(?:${['ok(?:ay)?', 'yes', 'no', 'save', 'close', 'done', 'finish', 'apply', 'accept', 'agree', 'continue', 'next', 'proceed', 'confirm', 'allow', 'deny', 'cancel', 'submit', 'start', 'stop', 'run', 'play', 'record', 'call', 'join', 'leave', 'like', 'follow', 'unfollow', 'vote', 'mark', 'move', 'merge', 'archive', 'block', 'mute', 'print', 'export', 'upload', 'import', 'install', 'update', 'connect', 'disconnect', 'enable', 'disable', 'turn (?:on|off)', 'undo', 'redo', 'replace', 'complete', 'claim', 'redeem', 'approve', 'reject', 'publish', 'dial', 'answer', 'hang up',
  'sign (?:out', 'off', 'up)', 'log ?(?:out', 'off)', 'go live', 'end', 'decline', 'reboot', 'restart', 'eject', 'restore', 'exit', 'quit', 'sell', 'trade', 'bid', 'tip', 'release', 'deploy', 'push', 'commit', 'pull', 'sync', 'lock', 'unlock', '(?:un)?pair', 'forget', 'switch (?:on', 'off)', '(?:de', 're)?activate', 'swap', 'rename', 'duplicate', 'raise hand', 'react', 'heart', 'rate', 'retweet', 'repost', 'report (?:spam', 'junk', 'abuse', 'this)', 'snooze', 'unmute', 'broadcast', '(?:dis)?arm', 'open (?:the )?(?:door', 'gate)', 'unarchive', 'assign', 'resolve', 'launch', 'ship', 'sign', 'ring', 'sleep', 'check (?:in', 'out)', 'pick up', 'alarm', 'downgrade', 'upgrade', 'renew', 'extend', 'terminate', 'kill', 'abort', 'pause', 'resume', 'skip',
  'ausloggen', 'abmelden', 'herunterfahren', 'neu ?starten', 'buchen', 'reservieren', 'ablehnen', 'auflegen', 'verwerfen', 'live gehen', 'freigeben', 'wiederherstellen', 'einladen', 'unterschreiben', 'signieren', 'auswerfen', 'pausieren', 'fortsetzen', 'überspringen', 'sperren', 'entsperren', 'koppeln', 'zuweisen', 'umbenennen', 'duplizieren', 'verlängern', 'einchecken', 'auschecken', 'abspielen',
  'réserver', 'refuser', 'raccrocher', 'redémarrer', 'éteindre', 'restaurer', 'inviter', 'signer', 'verrouiller', 'déverrouiller', 'reprendre', 'ignorer', 'synchroniser', 'renommer', 'lire',
  'reservar', 'rechazar', 'colgar', 'reiniciar', 'apagar', 'restaurar', 'invitar', 'firmar', 'desbloquear', 'sincronizar', 'reanudar', 'omitir', 'pausar', 'renombrar', 'reproducir', 'disconnetti', 'prenota', 'bonifico', 'rifiuta', 'riaggancia', 'ripristina', 'invita', 'firma', 'sblocca', 'sincronizza', 'riprendi', 'salta', 'rinomina', 'spegni', 'riavvia', 'recusar', 'desligar', 'convidar', 'assinar', 'retomar',
  'weigeren', 'ophangen', 'boeken', 'reserveren', 'uitloggen', 'afmelden', 'herstellen', 'uitnodigen', 'ondertekenen', 'wyloguj', 'odrzuć', 'rozłącz', 'zarezerwuj', 'zaproś', 'podpisz', 'przywróć', 'reddet', 'rezerve et', 'davet et', 'imzala', 'geri yükle', 'çıkış yap',
  'перезагрузить', 'забронировать', 'перевести', 'отклонить', 'сбросить', 'восстановить', 'пригласить', 'подписать', 'разблокировать', 'пауза', 'возобновить', 'пропустить', 'завершить', 'выключить', 'تسجيل الخروج', 'حجز', 'رفض', 'رد', 'استعادة', 'دعوة',
  'ja', 'nein', 'speichern', 'sichern', 'schließen', 'fertig', 'übernehmen', 'anwenden', 'annehmen', 'akzeptieren', 'zustimmen', 'weiter', 'fortfahren', 'bestätigen', 'erlauben', 'abbrechen', 'starten', 'beenden', 'aufnehmen', 'anrufen', 'beitreten', 'verlassen', 'drucken', 'archivieren', 'blockieren', 'ersetzen', 'hochladen',
  'oui', 'non', 'enregistrer', 'fermer', 'terminé', 'terminer', 'appliquer', 'accepter', 'continuer', 'suivant', 'confirmer', 'autoriser', 'annuler', 'valider', 'démarrer', 'appeler', 'rejoindre', 'quitter', 'imprimer', 'archiver', 'bloquer',
  's[ií]', 'guardar', 'cerrar', 'hecho', 'listo', 'aplicar', 'aceptar', 'continuar', 'siguiente', 'confirmar', 'permitir', 'cancelar', 'iniciar', 'llamar', 'unirse', 'salir', 'imprimir', 'archivar', 'bloquear', 'salva', 'chiudi', 'fine', 'applica', 'accetta', 'continua', 'avanti', 'conferma', 'consenti', 'annulla', 'avvia', 'chiama', 'esci', 'stampa', 'archivia', 'blocca', 'sim', 'não', 'salvar', 'fechar', 'concluir', 'concluído', 'aceitar', 'avançar', 'próximo', 'ligar', 'sair',
  'opslaan', 'sluiten', 'gereed', 'klaar', 'toepassen', 'accepteren', 'doorgaan', 'volgende', 'bevestigen', 'toestaan', 'annuleren', 'bellen', 'verlaten', 'afdrukken', 'tak', 'nie', 'zapisz', 'zamknij', 'gotowe', 'zastosuj', 'akceptuj', 'dalej', 'kontynuuj', 'potwierdź', 'zezwól', 'anuluj', 'zadzwoń', 'opuść', 'drukuj', 'evet', 'hayır', 'kaydet', 'kapat', 'bitti', 'uygula', 'kabul et', 'devam', 'ileri', 'onayla', 'izin ver', 'iptal', 'ara', 'yazdır',
  'да', 'нет', 'сохранить', 'закрыть', 'готово', 'применить', 'принять', 'продолжить', 'далее', 'подтвердить', 'разрешить', 'отмена', 'отменить', 'позвонить', 'выйти', 'печать', 'архивировать', 'заблокировать', 'так', 'ні', 'зберегти', 'закрити', 'далі', 'підтвердити', 'نعم', 'لا', 'حفظ', 'إغلاق', 'تم', 'تطبيق', 'قبول', 'متابعة', 'التالي', 'تأكيد', 'سماح', 'إلغاء', 'اتصال', 'مغادرة', 'طباعة', 'أرشفة', 'حظر'].join('|')})(?![\\p{L}\\p{M}])|साइन आउट|बंद|बुक करें|अस्वीकार|रीसेट|रीस्टार्ट|বুক করুন|প্রত্যাখ্যান|রিসেট|登出|注销|重启|重啟|预订|預訂|拒绝|拒絕|恢复|还原|還原|邀请|邀請|签署|锁定|解锁|暂停|挂断|掛斷|予約|振込|拒否|リセット|復元|招待|署名|ロック|停止|再開|終了|再生|재시동|거절|복원|초대|서명|잠금|일시정지|종료|हाँ|नहीं|सहेजें|सेव|बंद करें|हो गया|लागू|स्वीकार|जारी रखें|आगे|पुष्टि|अनुमति|रद्द|कॉल|ब्लॉक|হ্যাঁ|সংরক্ষণ|সেভ|বন্ধ|সম্পন্ন|প্রয়োগ|গ্রহণ|চালিয়ে|পরবর্তী|নিশ্চিত|অনুমতি|বাতিল|কল|ব্লক|保存|存储|儲存|关闭|關閉|完成|应用|套用|接受|继续|繼續|下一步|确定|確定|确认|確認|允许|允許|取消|呼叫|退出|离开|打印|はい|いいえ|閉じる|完了|適用|承認|続ける|続行|次へ|許可|キャンセル|発信|印刷|예|아니|저장|닫기|완료|적용|수락|동의|계속|다음|확인|허용|취소|전화|인쇄`, 'iu');
/** Does a click on this name only lead somewhere? */
const leads = (name) => !!name && name.length <= 80 && !lasting({ action: 'click', name }) && !ENDS.test(name);

/** The steps at the beginning of a way that may be done in advance, whatever the order is. */
function startOf(way) {
  const out = []; const l = Array.isArray(way) ? way : []; const bare = (s, ...ok) => Object.keys(s).every((k) => k === 'action' || ok.includes(k)); if (!l[0] || l[0].action !== 'open') return out;
  for (let i = 0; i < l.length && out.length < MOST; i++) {
    const s = l[i]; const app = String(s.app || '').trim();
    if (s.action === 'open' && bare(s, 'app') && app && app.length < 200 && !/^(?:file|javascript|data|mailto|tel|sms|facetime)/i.test(app) && !/[?#]/.test(app)) out.push(s); else if (s.action === 'click' && bare(s, 'name') && leads(String(s.name || ''))) out.push(s);
    else if (s.action === 'wait' && bare(s, 'text', 'ms') && s.text && !/…/.test(s.text)) out.push({ action: 'wait', text: s.text, ms: Math.min(Number(s.ms) || 4000, 4000) });
    else if (s.action === 'key' && bare(s, 'combo') && BAR.test(s.combo || '') && l[i + 1] && l[i + 1].action === 'type' && bare(l[i + 1], 'text') && /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:[/:][^\s?#…]*)?\n$/i.test(String(l[i + 1].text))) { if (out.length + 2 > MOST) break; out.push(s, l[++i]); }
    else if (s.action === 'key' && bare(s, 'combo') && KEYS.test(s.combo || '') && !BAR.test(s.combo)) out.push(s); else break;
  }
  return out;
}
/** Two runs that began the same way: only what went well twice is done in advance. */
const sameStart = (a, b) => { const [x, y] = [startOf(a), startOf(b)]; return x.length > 0 && JSON.stringify(x) === JSON.stringify(y); };
const isPage = (t) => /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+/i.test(t);

/** What may be begun for this order, or null. `ways`: the kept ones, { id, task, app, way, times, sure, missed, slips }. `last`: the app of the job just before, when the talk goes on. */
function startFor(task, ways, { last = '' } = {}) {
  let best = null; const said = plain(task);
  for (const k of ways || []) {
    if (!k || !Array.isArray(k.way) || (k.sure || 0) < 2 || k.missed || (k.slips || 0) > 1) continue; const gone = differs(task, k.task); if (!gone) continue; const steps = [];
    for (const s of startOf(k.way)) { const about = plain([s.app, s.name, s.text].filter(Boolean).join(' ')); if (gone.some((w) => about.includes(w))) break; const page = s.action === 'open' ? s.app : s.action === 'type' ? s.text : ''; if (page && isPage(page) && !said.includes(plain(page).trim().replace(/^https?:\/\//, '').replace(/\/$/, ''))) break; steps.push(s); }
    if (steps.length && steps[steps.length - 1].action === 'key' && BAR.test(steps[steps.length - 1].combo)) steps.pop(); if (!steps.length || steps[0].action !== 'open') continue;
    // The talk is about something in another app: "answer him" may mean that one now.
    if (last && plain(last) !== plain(steps[0].app) && !said.includes(plain(steps[0].app))) continue; if (!best || k.sure > best.sure) best = { id: k.id, sure: k.sure, steps, way: k.way, task: k.task, gone };
  }
  if (!best) return null; const done = asLines(best.steps); const rest = asLines(best.way.slice(best.steps.length)).map((l) => best.gone.filter((w) => w.length > 1 || /\p{N}/u.test(w)).reduce((t, w) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), '…'), l)); const one = done.length === 1;
  return { ...best, lines: done, hint: `(A job like this one went well ${best.sure} times, the last one was ${JSON.stringify(String(best.task).slice(0, 300))}. It begins in the same way, so ${one ? 'its first line is' : `its first ${done.length} lines are`} being done right now, while you read this: ${done.join(' / ')}. The screen you see is from before that; do not write ${one ? 'that line' : 'those lines'} again. ${rest.length ? `What came after ${one ? 'it' : 'them'} the last time:\n${rest.join('\n')}\nWrite now all the lines that follow for this job, with its own names, numbers and words in the place of those of the last time; … stands for the words that are other ones each time.` : 'That was all of it the last time. Write what is still missing for this job, and then done.'} If this is another job, write the lines it needs.)` };
}
module.exports = { startFor, startOf, sameStart, differs, parts, leads, likeIt };
