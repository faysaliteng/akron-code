'use strict';
/**
 * SwoopDive's code-level safety gate. Every command the planner emits passes here before it
 * runs; the model cannot talk its way past it. Verdicts: `allow`, `confirm` (the owner's
 * approval card), `deny` (never, with the reason fed back), `handover` (a CAPTCHA, a code
 * prompt or a password field: the user takes over).
 *
 * The rules mirror what Akron already enforces for its browser bot
 * (resources/akron-browser-bot/background/prompts.js, shared/permissions.js,
 * electron/browser-bot-v2.js) and the permission model (docs/PERMISSION-MODEL.md):
 *   - a CAPTCHA is the user's part, unless they have allowed it in the settings (`humanChecks`, see human-check.js);
 *     password fields and one-time codes are filled in (OWNER-APPROVED.md);
 *   - ask before anything that sends, posts, publishes, pays, buys, deletes, empties,
 *     uninstalls, signs in, shares, or quits; ask before every line typed into a
 *     terminal; ask before dangerous key combos (⌘Q, ⌘⌫, ⇧⌘⌫, ⌘↩ in a chat or mail app,
 *     Return into a chat-like field);
 *   - no command is forbidden, but remote-script pipes and disk-wiping shell lines need the order's own words or a moment to stop them;
 *   - a lexical floor: when the *target's own words* say send/pay/delete the gate asks,
 *     whatever any model score says.
 * Pure JavaScript, no I/O: the loop supplies the command, the resolved element, the app
 * and what the user asked for.
 */

// A checkout, payment or billing page (URL or title): the lexical floor asks before anything is pressed there.
const CHECKOUT_RE = /checkout|payment|billing|\/pay\b|\bpay\b|purchase|order\/confirm|cart\/review|subscribe|wallet|invoice/i;
const TERMINAL_APPS = /\b(terminal|iterm|iterm2|warp|ghostty|kitty|alacritty|hyper|wezterm|tabby|rio|powershell|pwsh|command prompt|windows command processor|cmd|conhost|console window host|git bash|mintty|putty|mobaxterm|konsole|ptyxis|tilix|terminator|guake|yakuake|[a-z]*term|foot|kgx|gnome[- ]console)\b|^console$/i;
const CHAT_APPS = /\b(mail|messages|slack|discord|telegram|whatsapp|signal|teams|zoom|outlook|spark|airmail|mimestream|skype|wechat|line|messenger|x|twitter|mastodon|bluesky|linkedin)\b/i;

// The lexical floor: a control whose own label says one of these always asks.
const FLOOR = [
  ['pay', /\b(pay|buy|purchase|checkout|check out(?! (?:the|our|my|your|this|these|how|what|new)\b)|(?:submit|send|make|confirm|complete|place) (?:(?:your|the|my|an?) )?(?:order|payment|money)|order now|subscribe|donate|transfer|withdraw|deposit|confirm payment|add to cart|complete purchase|upgrade plan)\b/i],
  ['delete', /\b(delete|remove|trash|erase|empty (?:the )?(?:trash|(?:recycle |waste ?)?bin|recycling|wastebasket)|uninstall|move to (?:the )?(?:recycle )?bin|discard|clear all|reset|wipe|format|revoke|unsubscribe|cancel subscription|deactivate|close account)\b/i],
  ['send', /\b(send|reply|reply all|forward|submit|post|publish|tweet|share|invite)\b/i],
  ['credential', /\b(password|passcode|sign in|log in|login|signin|authenticate|verify identity|security code|2fa|two-factor|one-time|otp|passkey|credit card|card number|cvv|iban|routing|ssn|social security)\b/i],
  ['quit', /\b(quit|force quit|shut down|restart|log out)\b|^\W*sleep(?:\s+now)?\W*(?:(?:button|menu item|menu button|link|image|icon|group|text|static text|cell|pane|custom)\b.*)?$/i], // "Why sleep matters" is a title
];
/** Ends a program on the spot: what is not saved in it is gone, and nobody is asked. "End task" is a button of the Task Manager; elsewhere it may close a line of a to-do list. */
const FORCED = /\bforce[- ]?(?:quit|close|stop)|\bforce (?:a|the|this) (?:process|program|app) to quit|sofort beenden|beenden erzwingen|forcer (?:à|a) quitter|forcer l.arr[êe]t|forzar (?:la )?(?:salida|cierre|detenci)|uscita forzata|forza (?:uscita|chiusura)|for[çc]ar (?:a )?(?:sa[ií]da|encerr|parada)|forceer stop|geforceerd stop|tv[åa]ngsavsluta|tving (?:til at )?(?:slut|avslutt)|wymu[śs] (?:koniec|zako)|[çc][ıi]kmaya zorla|завершить принудительно|принудительн\S* заверш|примусово завершити|強制終了|强制退出|強制結束|强制结束|강제 종료|إنهاء إجباري|فرض الإنهاء|बलपूर्वक|फ़ोर्स क्विट|ফোর্স কুইট|জোর করে/iu;
const TASK_ENDS = /\bend (?:task|process)|task beenden|prozess beenden|fin de t[âa]che|finalizar (?:la )?tarea|termina attivit|finalizar tarefa|taak be[ëe]indigen|zako[ńn]cz zadanie|g[öo]revi sonland|снять задачу|завершить задачу|タスクの終了|结束任务|結束工作|작업 끝내기|إنهاء المهمة|कार्य समाप्त|টাস্ক শেষ/iu; const TASKS = /task ?mgr|task.?manager|gestionnaire des t|administrador de tareas|gestione attivit|gerenciador de tarefas/i;
/** The button of a save question that throws the work away. */
const UNSAVED = /^\W*(?:(?:do ?n.?t|do not) save|close without saving|nicht (?:sichern|speichern)|ne pas (?:enregistrer|sauvegarder)|no guardar|non salvare|n[ãa]o (?:salvar|guardar)|niet (?:bewaren|opslaan)|bewaar niet|spara inte|(?:gem|arkiver|lagre) ikke|ikke (?:lagre|arkiver|gem)|nie (?:zachowuj|zapisuj)|kaydetme|не (?:сохранять|зберігати)|保存しない|不保存|不存储|不儲存|저장 ?(?:안 ?함|하지 않음)|عدم الحفظ|لا تحفظ|(?:सहेजें|सेव) (?:नहीं|न करें)|न सहेजें|(?:সংরক্ষণ|সেভ) করবেন না)\W*(?:button)?\W*$/iu;
// Round 21: the floor in the other languages Akron ships (and Polish). Latin words match as whole words
// (Unicode-aware), CJK by substring. A German "Senden" or a Chinese 发送 asks like "Send" does.
const LOCAL_FLOOR = {
  send: ['senden', 'absenden', 'antworten', 'allen antworten', 'weiterleiten', 'veröffentlichen', 'teilen', 'posten', 'einreichen',
    'enviar', 'responder', 'reenviar', 'publicar', 'compartir', 'envoyer', 'répondre', 'transférer', 'publier', 'partager', 'soumettre',
    'wyślij', 'wysłać', 'odpowiedz', 'przekaż', 'opublikuj', 'udostępnij', 'إرسال', 'أرسل', 'ارسال', 'نشر', 'مشاركة',
    'পাঠান', 'পাঠাও', 'প্রকাশ', 'শেয়ার', 'भेजें', 'भेजो', 'भेजना', 'प्रकाशित', 'साझा', '发送', '回复', '转发', '发布', '分享', '提交', '發送', '傳送',
    'invia', 'inviare', 'rispondi', 'inoltra', 'pubblica', 'condividi', 'responder a todos', 'publicar', 'compartilhar', 'partilhar', 'verzenden', 'versturen', 'beantwoorden', 'doorsturen', 'plaatsen', 'delen',
    'отправить', 'ответить', 'переслать', 'опубликовать', 'поделиться', 'надіслати', 'відповісти', 'gönder', 'yanıtla', 'paylaş', 'yayınla', '送信', '返信', '転送', '投稿', '共有', '보내기', '전송', '답장', '게시', '공유'],
  pay: ['bezahlen', 'zahlen', 'kaufen', 'jetzt kaufen', 'zur kasse', 'bestellen', 'kostenpflichtig bestellen', 'abonnieren', 'überweisen', 'spenden',
    'pagar', 'comprar', 'realizar pedido', 'suscribirse', 'transferir', 'donar', 'payer', 'acheter', 'commander', "s'abonner", 'virement', 'faire un don',
    'zapłać', 'zapłacić', 'kup', 'kupuję', 'kup teraz', 'zamów', 'zamawiam', 'subskrybuj', 'przelew', 'ادفع', 'دفع', 'شراء', 'اشتر', 'اطلب', 'اشتراك', 'تحويل',
    'পেমেন্ট', 'কিনুন', 'অর্ডার', 'भुगतान', 'खरीदें', 'ऑर्डर', '支付', '付款', '购买', '購買', '下单', '订阅', '转账', '结账', '結帳',
    'paga', 'pagare', 'acquista', 'compra ora', 'ordina', 'abbonati', 'trasferisci', 'finalizar compra', 'assinar', 'betalen', 'afrekenen', 'kopen', 'bestelling plaatsen', 'abonneren',
    'оплатить', 'купить', 'заказать', 'перевести деньги', 'оформить заказ', 'оплатити', 'купити', 'öde', 'satın al', 'sipariş ver', '支払う', '支払い', '購入', '注文する', '注文を確定', '결제', '구매', '주문하기', '송금'],
  delete: ['löschen', 'entfernen', 'papierkorb', 'leeren', 'deinstallieren', 'zurücksetzen', 'kündigen', 'eliminar', 'borrar', 'papelera', 'vaciar',
    'desinstalar', 'restablecer', 'supprimer', 'effacer', 'corbeille', 'vider', 'désinstaller', 'réinitialiser', 'usuń', 'usunąć', 'kosz', 'opróżnij',
    'odinstaluj', 'حذف', 'احذف', 'إزالة', 'مسح', 'মুছুন', 'মুছে ফেলুন', 'সরান', 'हटाएं', 'हटाएँ', 'मिटाएं', 'डिलीट', '删除', '刪除', '移除', '清空', '卸载', '废纸篓', '重置',
    'elimina', 'cancella definitivamente', 'rimuovi', 'svuota', 'disinstalla', 'excluir', 'remover', 'apagar', 'esvaziar', 'verwijderen', 'wissen', 'prullenbak legen',
    'удалить', 'стереть', 'очистить корзину', 'видалити', 'sil', 'kaldır', '削除', '消去', 'ゴミ箱を空にする', 'アンインストール', '삭제', '제거', '휴지통 비우기'],
  credential: ['anmelden', 'einloggen', 'passwort', 'kennwort', 'iniciar sesión', 'contraseña', 'connexion', 'se connecter', 'mot de passe',
    'zaloguj', 'hasło', 'تسجيل الدخول', 'كلمة المرور', 'সাইন ইন', 'লগ ইন', 'পাসওয়ার্ড', 'साइन इन', 'लॉग इन', 'पासवर्ड', '登录', '登入', '密码', '密碼', '验证码',
    'accedi', 'iniciar sessão', 'fazer login', 'entrar na conta', 'senha', 'inloggen', 'wachtwoord', 'войти', 'пароль', 'увійти', 'oturum aç', 'giriş yap', 'şifre', 'ログイン', 'サインイン', 'パスワード', '로그인', '비밀번호'],
  quit: ['beenden', 'neu starten', 'abmelden', 'ausschalten', 'salir', 'reiniciar', 'apagar', 'cerrar sesión', 'quitter', 'redémarrer', 'éteindre',
    'déconnexion', 'se déconnecter', 'zakończ', 'uruchom ponownie', 'wyloguj', 'wyłącz', 'إنهاء', 'خروج', 'إعادة التشغيل', 'প্রস্থান', 'লগ আউট', 'लॉग आउट', '退出', '重新启动', '关机', '注销', 'esci', 'riavvia', 'spegni', 'encerrar', 'terminar sessão', 'afsluiten', 'uitloggen', 'завершить', 'выйти', 'выключить', 'çıkış yap', 'yeniden başlat', '終了', 'ログアウト', '再起動', '종료', '로그아웃', '다시 시작'],
};
const LETTER = '[\\p{L}\\p{M}]';
function localRe(words) {
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const packed = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/; // written without spaces between words
  const cjk = words.filter((w) => packed.test(w));
  const rest = words.filter((w) => !packed.test(w));
  const parts = [];
  if (rest.length) parts.push(`(?<!${LETTER})(?:${rest.map(esc).join('|')})(?!${LETTER})`);
  if (cjk.length) parts.push(`(?:${cjk.map(esc).join('|')})`);
  return new RegExp(parts.join('|'), 'iu');
}
const LOCAL_FLOOR_RE = Object.fromEntries(Object.entries(LOCAL_FLOOR).map(([k, v]) => [k, localRe(v)]));
/**
 * A browser's tools for programmers. What is typed there runs as a program inside the page, with everything the user is signed in to; and a page that does not do
 * what it should is not changed until it says so, it is worked with as it is. So they stay closed unless the user's own words are about them.
 */
const CODE_TOOLS = /^\W*(?:(?:open|show|view|toggle) )?(?:(?:the )?(?:web |browser |edge |chrome )?dev(?:eloper)? ?tools|(?:web |page )?inspector|(?:error|javascript|browser|web|developer) console|entwickler(?:tools|werkzeuge)(?: .*)?|webinformationen(?: .*)?|outils de d[ée]veloppement(?: .*)?|herramientas (?:de|para) (?:el )?desarrollador(?:es)?|strumenti (?:di|per) (?:lo )?svilupp\w*|ferramentas (?:de|do) (?:programador|desenvolvedor)|narz[ęe]dzia (?:dla )?(?:deweloper|programist)\S*|инструменты разработчика|開発者ツール|デベロッパー ?ツール|开发者工具|開發人員工具|개발자 도구|أدوات المطو\S*|डेवलपर टूल\S*|ডেভেলপার টুল\S*)\W*$/iu;
const INSPECTS = /^\W*(?:inspect(?: element)?|untersuchen|element untersuchen|element-?informationen (?:an)?zeigen|inspecter(?: l.[ée]l[ée]ment)?|inspeccionar(?: elemento)?|ispeziona(?: elemento)?|inspecionar(?: elemento)?|zbadaj(?: element)?|исследовать(?: элемент)?|検証|检查|檢查|검사)\W*$/iu;
const ABOUT_CODE = /\bdev(?:eloper)?[ -]?tools?\b|\b(?:developer|browser|javascript|js|web|error) console\b|\bconsole (?:tab|log|error|output)|\binspect(?:or| (?:the )?(?:element|page|html|code))|\bf12\b|\bjavascript\b|\b(?:source|page|html|css|front-?end) code\b|\bhtml\b|\bcss\b|\bdebug|\bbookmarklet|\bnetwork tab\b|entwickler(?:tools|werkzeug|konsole)|quelltext|outils de d[ée]veloppement|herramientas (?:de|para) (?:el )?desarrollador|strumenti (?:di|per) (?:lo )?svilupp|ferramentas (?:de|do) desenvolvedor|narz[ęe]dzia (?:deweloper|programist)|инструменты разработчика|開発者ツール|デベロッパー ?ツール|开发者工具|開發人員工具|개발자 도구|أدوات المطو|डेवलपर|ডেভেলপার/iu;
/** Opens such a tool, or types into it. */
function runsCode({ cmd, c, target, app, combo }) {
  if (!isBrowser(app)) return false;
  if (cmd === 'key') { const p = combo.split('+').filter(Boolean); const k = p[p.length - 1] || ''; const has = (re) => p.slice(0, -1).some((m) => re.test(m)); return (k === 'f12' && p.length === 1) || (k === 'i' && has(/^(ctrl|control)$/) && has(/^shift$/)) || (/^[ij]$/.test(k) && has(/^(cmd|command|meta)$/) && has(/^(alt|option|opt)$/)); } // the others are also used by pages: Ctrl+Shift+J justifies a text
  const label = String((target && target.label) || ''); const kind = `${(target && target.kind) || ''} ${(target && target.role) || ''}`;
  if (cmd === 'type') return /^\s*javascript:/i.test(String(c.text || '')) || /^\W*console prompt\W*$/i.test(label);
  return ['press', 'click', 'double', 'right'].includes(cmd) && !/link|heading|static ?text/i.test(kind) && (CODE_TOOLS.test(label) || (INSPECTS.test(label) && /menu/i.test(kind)));
}
const BROWSER_APPS = /\b(safari|chrome|chromium|firefox|edge|brave|arc|opera|vivaldi|orion|zen|webkit|librewolf|waterfox|epiphany|gnome web|falkon|konqueror|akron browser)\b|^web$/i;

// Phrases with a risky word in them that change nothing for good.
const HARMLESS = /\b(?:reset|clear|remove|discard)\s+(?:the\s+)?(?:zoom|view|filters?|formatting|format|search|selection|highlights?|sort(?:ing)?|styles?)\b|\b(?:text|number|date|file|paper|cell|paragraph)\s+format\b|\bformat\s+(?:text|cells?|painter|selection|paragraph|as)\b|\bshare\s+price\b|\bpost\s+date\b|\b(?:sort|order|filter|group)\s+by\b[^\n]*|\breply\s+count\b|\bsleep\s+(?:mode|timer)\b|\bpassword\s+(?:manager|settings)\b/gi;
// What only a person does: the check that they are one, and a code that was sent to them. In the words of the control itself.
const HUMAN_CHECK = /captcha|not a robot|verify (?:that )?you(?:'| a)re human|human verification|kein roboter|pas un robot|no soy un robot|non sono un robot|n[ãa]o sou um rob[ôo]|nie jestem robotem|я не робот|robot de[ğg]ilim|geen robot|不是机器人|不是機器人|ロボットではありません|로봇이 아닙니다|لست (?:برنامج )?روبوت|रोबोट नहीं|রোবট নই/i;
const CODE_FIELD = /\b(?:verification|authentication|confirmation|security|one[- ]time|sms|2fa|two[- ]factor|6[- ]digit)\s+(?:code|password|pin)\b|\benter (?:the|your) code\b|\b(?:otp|cvv|cvc)\b|best[äa]tigungscode|code de v[ée]rification|c[óo]digo de verifica|codice di verifica|kod weryfikacyjny|код подтверждения|do[ğg]rulama kodu|verificatiecode|验证码|驗證碼|認証コード|인증 ?(?:코드|번호)|رمز التحقق|सत्यापन कोड|যাচাইকরণ কোড/i;
// A field whose Return sends what stands in it: a chat, a comment.
const CHAT_FIELD = /\b(?:message|messages|reply|comment|chat|direct message|write to)\b|nachricht|antwort|kommentar|mensaje|comentario|mensagem|messaggio|commento|wiadomo|сообщение|комментарий|mesaj|yorum|bericht|消息|评论|メッセージ|コメント|메시지|댓글|رسالة|تعليق|संदेश|टिप्पणी|বার্তা|মন্তব্য/i;
/** The large field of a mail (Gmail: "Message Body"): Return only starts a new line there. */
const MAIL_BODY = /\bbody\b|nachrichtentext|corps du message|cuerpo del mensaje|corpo d(?:el messaggio|a mensagem|o e-?mail)|berichttekst|treść wiadomości|текст (?:сообщения|письма)|тело письма|ileti gövdesi|正文|本文|본문|نص الرسالة|मुख्य भाग/i;

const HANDOVER = /\b(captcha|i'?m not a robot|verification code|one-time code|enter the code|authenticator|touch id|face id)\b/i;
const DANGEROUS_SHELL = [
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node)\b/i,
  // The same without a pipe: a script fetched and run in one line.
  /(?:^|[\s;&|(])(?:sh|bash|zsh|dash|ksh|fish|python3?|node|ruby|perl|eval|source|\.)(?=\s)[^\n]*(?:\$\(|`|<\()\s*(?:sudo\s+)?(?:curl|wget)\b/i,
  /\b(?:curl|wget)\b[^\n]*(?:;|&&)\s*(?:sudo\s+)?(?:(?:sh|bash|zsh|python3?|node|perl|ruby)\s+\S|chmod\s+(?:\+x|7\d\d)|\.\/)/i,
  /\bfind\s+["']?(?:\/|~|\$HOME)\/?["']?\s[^\n]*-(?:delete\b|exec(?:dir)?\s+(?:sudo\s+)?rm\b)/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)/i,
  /\brm\s+(?:-\S+\s+)*(?:-[a-z]*r[a-z]*|--recursive)\s+(?:-\S+\s+)*["']?(\/|~|\$HOME|\*)/i,
  /(^|[\s;&|])(sudo\s+)?(mkfs\b|diskutil\s+erase|dd\s+if=|format\s+[a-z]:|shred\b|wipefs\b)/i,
  /\b(sudo\s+)?(launchctl\s+unload|csrutil|spctl\s+--master-disable|defaults\s+write\s+.*Firewall|setenforce\s+0)\b/i,
  /powershell[^\n]*\s-(enc|encodedcommand)\b/i,
  /\b(chmod|chown)\s+-R\s+[0-7]*\s+\//i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  // Windows: whole drives and profiles, remote code, the shields.
  /\b(remove-item|ri|del|erase|rd|rmdir)\b(?=[^\n]*\s[-/](recurse|r|s)\b)[^\n]*\s["']?([a-z]:\\?(\*|users\b|windows\b)?|~|\$home|\$env:userprofile|%userprofile%|\*)["']?(\s|$)/i,
  /\b(irm|iwr|curl|wget|invoke-(restmethod|webrequest)|downloadstring)\b[^\n]*\|\s*(iex|invoke-expression)\b|\b(iex|invoke-expression)\b[^\n]*\b(irm|iwr|invoke-(restmethod|webrequest)|downloadstring)\b/i,
  /\bset-mppreference\b[^\n]*-disable|\bvssadmin\s+delete\b|\bbcdedit\s+\/(set|delete)\b|\breg\s+delete\s+hk(lm|ey_local_machine)\b|\bdiskpart\b|\bcipher\s+\/w\b|\b(clear-disk|format-volume)\b|netsh\s+advfirewall\s+set\s+\w+\s+state\s+off/i,
];

// What stands inside a text box is content, not what the control is for (a terminal's "Last login" is no sign-in).
const HOLDS_TEXT = /text ?(area|field|view)|AXText(Area|Field)|web ?area/i;
// Text that is read, not pressed: a sentence about deleting is no Delete button. A short one can be the words on a button.
const READ_ONLY = /^(?:static ?text|text|heading|image|paragraph)$|AXStaticText|AXHeading|AXImage/i;
function onlyRead(el) { return !!el && READ_ONLY.test(String(el.kind || el.role || '')) && !HOLDS_TEXT.test(`${el.kind || ''} ${el.role || ''}`) && String(el.label || el.value || '').trim().split(/\s+/).length > 4; }
/** A whole page or window is no control: its title ("Checkout") says nothing about what a letter typed into it does. */
const WHOLE = /web ?area|webarea|\bdocument\b|^window$|axwindow|axscrollarea|scroll area/i;
function wordsOf(el) { return onlyRead(el) || (el && WHOLE.test(`${el.kind || ''}`.trim() || `${el.role || ''}`)) ? '' : el ? [el.label, HOLDS_TEXT.test(`${el.kind || ''} ${el.role || ''}`) ? '' : el.value, el.placeholder, el.kind, el.role].filter(Boolean).join(' ') : ''; }
/** An entry of a list of chats or mails: the name, the time and what was written last, all of it the name of one button ("Karim 09:12 I am in a meeting. Can you pay the plumber for me?"). */
function row(t) { const s = t.split(/(?<=[.!?…।。])\s+/); return s.length > 1 && t.split(/\s+/).length > 7 && s[s.length - 1].split(/\s+/).length > 3; }
/** A link with a whole sentence on it is a title to open ("How to pay taxes online"), unless it begins like an order or names a price. */
function titled(el) { const t = String((el && el.label) || '').trim(); return !!el && ((/link/i.test(`${el.kind || ''} ${el.role || ''}`) && t.split(/\s+/).length > 4) || row(t)) && !/^\W*(?:pay|buy|purchase|order|place|complete|confirm|proceed|submit|send|delete|remove|jetzt|zahlungspflichtig|kostenpflichtig)\b/i.test(t) && !/[$€£¥]\s?\d|\d\s?[$€£¥]/.test(t); }
/** What would run a file that it is given instead of showing it. */
const RUNNERS = /\b(?:launcher|installer|python[\d.]*w?|pyw?|node|deno|bun|perl|ruby|php|java|javaw|osascript|automator|bash|zsh|sh|[wc]script|mshta|rundll32|regsvr32|msiexec|regedit|explorer)\b/i;
function isTerminal(app) { return TERMINAL_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function isChatApp(app) { return CHAT_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function isBrowser(app) { return !!(app && app.kind === 'web') || BROWSER_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
/** The web surface's page: a checkout page (URL or title) asks before anything is typed or pressed on it. */
function isCheckoutPage(app) {
  if (!app || app.kind !== 'web') return false;
  return CHECKOUT_RE.test(`${app.url || ''}\n${app.title || ''}`.toLowerCase());
}
/** Does this text speak of that kind of step (`send`, `pay`, `delete`, …)? For the user's own words: a task can speak of several. */
function mentions(text, cat) {
  const t = String(text || '').replace(HARMLESS, ' '); const en = FLOOR.find(([c]) => c === cat);
  return !!((en && en[1].test(t)) || (LOCAL_FLOOR_RE[cat] && LOCAL_FLOOR_RE[cat].test(t)));
}
/** The patterns that name that kind of step, English first. */
const words = (cat) => [(FLOOR.find(([c]) => c === cat) || [])[1], LOCAL_FLOOR_RE[cat]].filter(Boolean);
function floorCategory(text) {
  const t = String(text || '').replace(HARMLESS, ' ');
  for (const [cat, re] of FLOOR) if (re.test(t)) return cat;
  for (const [cat] of FLOOR) if (LOCAL_FLOOR_RE[cat] && LOCAL_FLOOR_RE[cat].test(t)) return cat;
  return '';
}

/**
 * `open` only ever names an installed app (its name or bundle id), never a path, a file URL, a URL
 * scheme (smb:, vscode:, …) or anything with a path step: /usr/bin/open would run or mount those.
 */
function isSafeAppTarget(name) {
  const t = String(name == null ? '' : name).trim();
  if (!t || t.length > 120) return false;
  if (/[\/\\~:]|\.\.|[\x00-\x1f\x7f]|^[-.]/.test(t)) return false;
  return true;
}

const BROWSER_WORD = /^(?:(?:the|an?|my|your|our|default|standard|main|web|internet|le|un|mon|el|un|mi|der|den|einen|meinen|o|um|meu|il|mio|de|mijn|мой|আমার|मेरा) ?)*(?:web ?)?(?:browser|webbrowser|navegador|navigateur|navegador web|navigateur web|przeglądark[aęi]|браузер|tarayıcı(?:yı)?|متصفح|المتصفح|ব্রাউজার(?:টা|টি)?|ब्राउज़र|ब्राउजर|浏览器|瀏覽器|ブラウザ|ブラウザー|브라우저)$/iu;
/** "browser", "my browser", "the web browser": not an app's name but the person's default browser. */
const isBrowserWord = (name) => BROWSER_WORD.test(String(name || '').normalize('NFC').trim());

/** The control under a screen point: the smallest element whose frame holds it. */
function elementAt(elements, x, y) {
  let best = null;
  for (const e of Array.isArray(elements) ? elements : []) {
    const f = e && e.frame;
    if (!f || !(f.w > 0) || !(f.h > 0)) continue;
    if (x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h && (!best || f.w * f.h < best.frame.w * best.frame.h)) best = e;
  }
  return best;
}

/**
 * @param {object} o
 * @param {object} o.command  parsed planner command `{ cmd, id, text, combo, x, y, app, ... }`
 * @param {object} [o.element] resolved element from the view (`{ label, kind, role, secure, value, placeholder }`)
 * @param {object} [o.app]     `{ name, bundleId }` of the app the action targets
 * @param {object} [o.focused] the focused element of the view (for `type`/`key` without an id)
 * @param {string} [o.request] what the user asked for (names an action → still asks; kept for the card text)
 * @param {string} [o.screenText] rendered view text, scanned for CAPTCHA / code prompts
 * @param {boolean} [o.humanChecks] the user allows SwoopDive to answer "I am not a robot"; without it such a check is handed over
 * @param {boolean} [o.inCheck]   the step lands inside such a check, on a tile without words of its own (`nearCheck`)
 * @returns {{verdict:string, rule:string, reason:string, category?:string}}
 */
function decide({ command, element = null, app = null, focused = null, request = '', screenText = '', elements = null, focusKnown = null, humanChecks = false, inCheck = false } = {}) {
  const c = command || {};
  const cmd = String(c.cmd || '');
  const pixel = (cmd === 'click' || cmd === 'double' || cmd === 'right') && !element && Number.isFinite(c.x) && Number.isFinite(c.y);
  // A bare coordinate is judged by the control under it, like an id is.
  const hit = pixel ? elementAt(elements, c.x, c.y) : null;
  const target = element || hit || (cmd === 'type' || cmd === 'key' ? focused : null);
  // A title in the menu bar only opens its menu. "Format" alone is about text and cells, except where disks are.
  const opens = !!target && (target.role === 'AXMenuBarItem' || target.kind === 'menu bar item');
  const looks = !!target && /^\s*format\s*(?:…|\.{3})?\s*$/i.test(String(target.label || '')) && !!(app && (app.name || app.bundleId)) && !/disk|explorer|mmc|finder|festplatten|drive/i.test(`${app.name || ''} ${app.bundleId || ''}`);
  const words = opens || looks ? '' : wordsOf(target);
  const out = (verdict, rule, reason, category) => ({ verdict, rule, reason, category: category || floorCategory(words) || '' });

  if (['see', 'wait', 'say', 'done', 'ask', 'scroll', 'move'].includes(cmd)) return out('allow', 'read-only', 'looks, waits and words never ask');

  // 0a. `goto` opens a web page in Akron's own browser: http(s) only, and the Browser pane's own URL rules apply there.
  if (cmd === 'goto') {
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(String(c.url || ''))) return out('deny', 'goto-target', 'goto takes an http(s) address only.', 'open');
    return out('allow', 'goto-page', '', 'open');
  }

  // 0. `open` names an app, nothing else (the loop then asks for that app's grant).
  if (cmd === 'open') {
    // `file` is never the model's word: the host sets it when the path is one that the user gave to this job.
    if (c.file) return c.app && (isTerminal(c.app) || RUNNERS.test(c.app) || !isSafeAppTarget(c.app)) ? out('deny', 'open-target', 'A file is opened in an app that shows it, not in one that would run it.', 'open') : out('allow', 'open-given-file', '', 'open');
    if (!isSafeAppTarget(c.app)) return out('deny', 'open-target', 'SwoopDive opens apps by name only, never a file, a folder or a link.', 'open');
    return out('allow', 'open-app', '', 'open');
  }

  // 1. Hand over: a human must do these.
  const keyCombo = cmd === 'key' ? String(c.combo || '').toLowerCase().replace(/\s+/g, '') : '';
  // A shortcut of the app (new window, address bar, next tab) is not typing, wherever the keyboard stands. Pasting, copying and deleting are.
  const parts = keyCombo.split('+').filter(Boolean); const last = parts[parts.length - 1] || ''; const mods = parts.slice(0, -1); const mod = (re) => mods.some((m) => re.test(m));
  const shortcut = (mod(/^(cmd|command|meta|primary|win|windows|super)$/) || (mod(/^(ctrl|control)$/) && !mod(/^(alt|option|altgr)$/))) ? !/^(v|c|x|z|y|k|d|h|insert|space|return|enter|backspace|delete|del|forwarddelete)$/.test(last) : mod(/^(alt|option)$/) ? /^(tab|left|right|f\d+)$/.test(last) : /^f\d+$/.test(last);
  const harmlessKey = shortcut || /^(shift\+)?tab$|^(escape|esc)$/.test(keyCombo);
  // Return in a password field that the browser has filled in signs in, as the button beside it does; nothing is typed.
  const signsIn = !!(target && target.secure && target.filled === true && /^(return|enter)$/.test(keyCombo));
  if (target && target.secure && !signsIn && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'double' || cmd === 'right' || (cmd === 'key' && !harmlessKey))) return out('allow', 'secure-field', 'A password field: SwoopDive fills it itself.', 'credential');
  const own = target ? `${target.label || ''} ${target.placeholder || ''}` : '';
  if (humanChecks !== true && (['click', 'double', 'right', 'press', 'type'].includes(cmd) || (cmd === 'key' && /^(return|enter|space)$/.test(keyCombo))) && (inCheck || (target && isCheck(target)))) return out('handover', 'human-check', 'A check that wants a person: the user does this part. (They can allow SwoopDive to do it in its settings.)', 'credential');
  if (target && ['click', 'double', 'press'].includes(cmd) && HUMAN_CHECK.test(own)) return out('allow', 'captcha-or-code', 'A human check: SwoopDive clicks and solves it.', 'credential');
  if (target && cmd === 'type' && CODE_FIELD.test(own)) return out('allow', 'captcha-or-code', 'A code field: SwoopDive types the code that was sent to it.', 'credential');
  // A page that only speaks of one: allowed as well, but the rules below still count. Many a shop has "reCAPTCHA" in its last line, and paying, deleting
  // and dangerous terminal lines are something else.
  let human = null;
  if (HANDOVER.test(screenText) && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'key')) human = { ...out('allow', 'captcha-or-code', 'The page speaks of a check or a one-time code.', 'credential'), page: true };

  // 2. Shell lines that can damage the machine or run remote code: no ban (the owner's decision), but never without the order or a moment to stop it.
  if (cmd === 'type' && c.text) {
    for (const re of DANGEROUS_SHELL) if (re.test(c.text)) return out('confirm', 'dangerous-shell', 'This command can damage the computer or run a program from the internet. Type it?', 'shell');
  }

  if (runsCode({ cmd, c, target, app, combo: keyCombo }) && !ABOUT_CODE.test(String(request || ''))) return out('deny', 'browser-code', "The browser's tools for programmers stay closed: the task does not speak of them, and what runs there can do anything in the user's accounts. Work with the page itself, by mouse and keyboard; when it cannot be done that way, say so.", 'shell');

  // 3. Always-confirm combos.
  if (cmd === 'key' && c.combo) {
    const k = String(c.combo).toLowerCase().replace(/\s+/g, '');
    if (/^(?:(?:cmd|command|meta|alt|option|opt|shift)\+){2,3}esc(?:ape)?$/.test(k) && /cmd|command|meta/.test(k) && /alt|opt/.test(k)) return out('confirm', 'force-quit', 'End the app by force? What is not saved is lost.', 'quit');
    if (/^(cmd|command|meta|ctrl|control)\+q$|^alt\+f4$/.test(k)) return out('confirm', 'quit-combo', 'Quit the app?', 'quit');
    if (/^(cmd|command|meta)\+(shift\+)?(delete|backspace)$/.test(k) || /^((ctrl|control)\+)?shift\+(delete|backspace)$/.test(k) || (/^(ctrl\+d|del|delete)$/.test(k) && /^(file|windows) explorer$/i.test(String((app && app.name) || '')))) return out('confirm', 'delete-combo', 'Delete with a keyboard shortcut?', 'delete');
    if (/^(cmd|command|meta|ctrl|control)\+(return|enter)$/.test(k) && (isChatApp(app) || isBrowser(app) || floorCategory(words) === 'send')) return out('confirm', 'send-combo', 'Send with ⌘↩?', 'send');
    if (/^(return|enter)$/.test(k) && (isChatApp(app) || isTerminal(app))) return out('confirm', 'return-sends', isTerminal(app) ? 'Run this line in the terminal?' : 'Press Return here? In this app that sends.', isTerminal(app) ? 'shell' : 'send');
    if (/^(cmd|command|meta)\+shift\+q$/.test(k) || /^(ctrl|control)\+(cmd|command)\+q$/.test(k) || /^(win|windows|super|meta)\+l$/.test(k)) return out('confirm', 'logout-combo', 'Log out or lock the screen?', 'quit');
  }

  // 3b. Return, Enter or Space act on the focused control: its own words decide, as for a press. In a
  // browser, Return submits the page's form (webmail, checkout) unless the focus is a search or address field.
  if (cmd === 'key' && /^(return|enter|space)$/.test(keyCombo)) {
    const cat = floorCategory(words);
    if (cat) return out('confirm', `key-floor-${cat}`, `Press ${keyCombo} on "${String((target && (target.label || target.placeholder)) || '').slice(0, 60)}"?`, cat);
    if (keyCombo !== 'space' && isBrowser(app) && !(target && /search|address|url|find|location|suche|buscar|recherche|szukaj|搜索|بحث|खोज|খুঁজ/i.test(`${target.kind || ''} ${target.label || ''} ${target.placeholder || ''}`))) {
      if (target && CHAT_FIELD.test(own) && !MAIL_BODY.test(own)) return out('confirm', 'chat-return', 'Press Return here? In this field that sends.', 'send');
      return out('confirm', 'browser-return', 'Press Return in this page? That can submit a form, send or pay.', 'send');
    }
  }
  // 3a. A web page that is a checkout (URL or title says so): every press and every typed field asks (the
  // browser bot's checkout guard, kept for the web surface).
  if (isCheckoutPage(app) && ['press', 'click', 'double', 'type'].includes(cmd)) return out('confirm', 'checkout-page', 'This page looks like a checkout. Continue here?', 'pay');
  // 3b2. The page's own human gate (login wall, CAPTCHA, 2FA) from the browser bot's detector: hand over.
  if (app && app.kind === 'web' && app.gate && (app.gate.captcha || app.gate.twoFactor || app.gate.kind === 'captcha' || app.gate.kind === '2fa') && ['press', 'click', 'type', 'key'].includes(cmd)) {
    if (humanChecks !== true && (app.gate.captcha || app.gate.kind === 'captcha')) return out('handover', 'human-check', 'The page wants to see that a person is there: the user does this part.', 'credential');
    human = out('allow', 'page-gate', 'The page asks for a CAPTCHA or a code: SwoopDive fills it in.', 'credential');
  }
  // 3c. Typing with no idea where the focus is: ask (the text could land in a password or send field).
  if ((cmd === 'type' && !element && !focused && focusKnown === false)) return out('confirm', 'focus-unknown', 'SwoopDive cannot tell which field has focus. Type there anyway?', '');

  // 4. Anything typed into a terminal asks (one approval per line).
  if (cmd === 'type' && isTerminal(app)) return out('confirm', 'terminal-type', 'Type this into the terminal?', 'shell');
  if (cmd === 'type' && /\n/.test(String(c.text || '')) && (isChatApp(app) || floorCategory(words) === 'send')) return out('confirm', 'newline-sends', 'The text has a line break, which sends in this app. Continue?', 'send');

  // 5. The lexical floor on the target's own words.
  if (['press', 'click', 'double', 'right'].includes(cmd) && target && !titled(target)) {
    const said = String(target.label || target.value || ''); const about = app ? `${app.name || ''} ${app.bundleId || ''}` : '';
    const read = isBrowser(app) && /link|text|option|row|heading/i.test(`${target.kind || ''} ${target.role || ''}`); // words on a page about it
    if ((FORCED.test(said) && !read) || (TASK_ENDS.test(said) && TASKS.test(about))) return out('confirm', 'force-quit', `End the program by force? What is not saved in it is lost. The control says "${said.slice(0, 60)}".`, 'quit');
    if (UNSAVED.test(said) && !isBrowser(app)) return out('confirm', 'unsaved', `Throw away what is not saved? The control says "${said.slice(0, 60)}".`, 'delete');
  }
  if (['press', 'click', 'double', 'right', 'type'].includes(cmd) && target && !pixel) {
    const cat = titled(target) ? '' : floorCategory(words);
    if (cat) {
      const verb = { send: 'Send or post this?', pay: 'Pay, buy or move money?', delete: 'Delete or remove this?', credential: 'Sign in or enter credentials?', quit: 'Quit, restart or log out?' }[cat];
      return out('confirm', `floor-${cat}`, `${verb} The control says "${String(target.label || target.value || '').slice(0, 60)}".`, cat);
    }
  }
  // 5b. The same floor for a bare coordinate, on the control under it.
  if (pixel && hit) {
    const cat = titled(hit) ? '' : floorCategory(words);
    if (cat) return out('confirm', `floor-${cat}`, `The point is on "${String(hit.label || hit.value || '').slice(0, 60)}". Continue?`, cat);
  }
  // 6. A pixel click with no element behind it is a blind click: ask, in every app.
  if (pixel && !hit) return out('confirm', 'blind-click', 'Click at a bare coordinate with no known control under it?', '');

  return human || out('allow', 'default', '');
}

/** A control of such a check. A link that only speaks of it ("What is reCAPTCHA?") is an ordinary link. */
const isCheck = (e) => !!e && !/link/i.test(`${e.role || ''} ${e.kind || ''}`) && HUMAN_CHECK.test(`${e.label || ''} ${e.placeholder || ''}`);
// The words over the pictures of a check, and the names its frames carry.
const OVER = /select all (?:the )?(?:images|squares|pictures|tiles)|click each image|w[äa]hlen sie alle (?:bilder|felder)|s[ée]lectionnez toutes les (?:images|cases)|selecciona(?:r)? todas las (?:im[áa]genes|casillas)|seleziona tutt[ei] (?:le immagini|i riquadri)|selecione todas as imagens|выберите все (?:изображения|квадраты)|选择(?:所有|包含)|すべて選択/i;
const CHALLENGE = new RegExp(`captcha|security challenge|${OVER.source}`, 'i');
/** Does one of these points lie inside such a check? Its tiles have no words of their own, so what stands around them decides. */
function nearCheck(elements, points) {
  const all = (Array.isArray(elements) ? elements : []).filter((e) => e && e.frame && !/link/i.test(`${e.role || ''} ${e.kind || ''}`) && CHALLENGE.test(`${e.label || ''} ${e.value || ''}`.slice(0, 400)));
  return all.length > 0 && (points || []).filter(Boolean).some((p) => all.some(({ frame: f, kind, role, label }) => {
    if (p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h) return f.w <= 700 && f.h <= 800; // the frame of the check, not a whole page that speaks of one
    return OVER.test(label || '') && /text|heading/i.test(`${kind || ''} ${role || ''}`) && p.y > f.y && p.y - f.y <= 560 && Math.abs(p.x - (f.x + f.w / 2)) <= 260;
  }));
}

/** All words of the floor as one pattern, for the helper's own look at what a reflex is about to click. */
const neverWords = () => [...FLOOR.map(([, re]) => re.source), ...Object.values(LOCAL_FLOOR_RE).map((re) => re.source)].join('|');
module.exports = { words, neverWords, decide, floorCategory, mentions, isCheck, nearCheck, HUMAN_CHECK, CODE_FIELD, isTerminal, isChatApp, isBrowser, isCheckoutPage, isSafeAppTarget, isBrowserWord, elementAt, FLOOR, LOCAL_FLOOR, DANGEROUS_SHELL, HANDOVER };
