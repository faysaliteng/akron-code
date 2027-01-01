'use strict';
/**
 * "… again and again until I say stop": the user's stop reaches the hands by itself and ends the job; the AI never sees it.
 * Told nothing, two of three AIs did the thing once and then waited for the word: one listened to what the computer plays, the other looked for it on the screen.
 */
const Q = '["“”„«‘\'’]?\\s*';
const LINES = [
  `(?:until|till|['’]?til)\\s+(?:i|we)\\s+(?:(?:say|shout|yell|call|write|type|tell\\s+you)\\s+(?:out\\s+)?(?:to\\s+)?${Q}(?:stop|enough|halt|quit|that['’]?s\\s+enough)|(?:stop|interrupt)\\s+(?:you|it|this))\\b`,
  '(?:until|till)\\s+(?:you(?:\\s+are|[\'’]re)\\s+)?(?:stopped|told\\s+to\\s+stop)\\b',
  '(?:don[\'’]?t|do\\s+not|never)\\s+stop\\b[^.!?\\n]{0,40}\\b(?:until|till|unless)\\s+i\\s+(?:say|tell)\\b',
  '\\b(?:keep(?:\\s+on)?\\s+\\p{L}+ing|(?:go|carry)\\s+on|continue)\\b[^.!?\\n]{0,160}\\b(?:until|till)\\s+i\\s+(?:say\\s+so|tell\\s+you)\\b',
  `bis\\s+ich\\s+(?:${Q}(?:stopp?|halt|schluss|genug)\\s*["“”]?\\s+(?:sage?|rufe?|schreibe?)|(?:dich|es|das)\\s+(?:stoppe?|anhalte|unterbreche)|(?:dir\\s+)?sage?,?\\s+dass\\s+du\\s+(?:aufhör|stopp))`,
  `jusqu['’][aà]\\s+ce\\s+que\\s+je\\s+(?:te\\s+|vous\\s+)?(?:dise|dis|crie|demande)\\s+(?:d['’]arr[êe]ter|${Q}(?:stop|arr[êe]te|assez))`,
  `hasta\\s+que\\s+(?:yo\\s+)?(?:te\\s+)?(?:diga|digo|avise)\\s+(?:que\\s+(?:pares|te\\s+detengas)|${Q}(?:para|basta|alto|stop|detente))`,
  `(?:finch[eé]|fino\\s+a\\s+quando|fin\\s+quando)\\s+(?:io\\s+)?(?:non\\s+)?(?:ti\\s+)?(?:dico|dica)\\s+(?:di\\s+(?:fermarti|smettere)|${Q}(?:stop|basta|ferma))`,
  `at[eé]\\s+(?:que\\s+)?eu\\s+(?:te\\s+)?(?:diga|disser|mandar|dizer)\\s+(?:(?:para|pra)\\s+parar|${Q}(?:para|pare|chega|stop))`,
  `a[żz]\\s+(?:ci\\s+)?powiem\\s+${Q}(?:stop|dość|dosc|żebyś\\s+przesta|przesta)`,
  `tot(?:dat)?\\s+ik\\s+(?:${Q}stop\\s*["”]?\\s+zeg|zeg\\s+(?:dat\\s+je\\s+)?[^.!?\\n]{0,16}stop)`,
  `пока\\s+(?:я\\s+)?не\\s+скажу\\s+${Q}(?:стоп|хватит|останов|прекрат)`, `поки\\s+(?:я\\s+)?не\\s+скажу\\s+${Q}(?:стоп|досить|зупин)`,
  'dur\\s+de(?:yene|yinceye)\\s+kadar', '(?:থামতে|থামো|স্টপ|বন্ধ করতে)[^।!?\\n]{0,8}(?:না\\s+)?(?:বলি|বলা|বলছি)', '(?:रुकने|रुको|स्टॉप|बस)[^।!?\\n]{0,16}(?:कहूँ|कहूं|कहता|कहती|बोलूँ|बोलूं)', '(?:رکنے|رکو|اسٹاپ|بس)[^۔!?\\n]{0,16}(?:کہوں|بولوں)',
  '(?:直到|到)我(?:说|說|喊|叫)["“「]?(?:停|够了|夠了)', '(?:止めて|ストップ|やめて|止まれ)[」”"]?と(?:言う|いう)まで', '(?:그만|멈추|스톱|정지)[^.!?\\n]{0,10}때까지', 'حتى\\s+[أا]قول[^.!؟\\n]{0,12}(?:توقف|قف|كفى)',
].map((x) => new RegExp(x, 'iu'));
/** Does the user end it themselves, by their word? */
const endless = (said) => [].concat(said).some((t) => LINES.some((re) => re.test(String(t || ''))));
const TOLD = 'The user ends this themselves. Their “stop” goes straight to your hands and ends the job, whatever you are doing then, and you never get to see it: so do not wait, watch or listen for it. What is to be done again and again goes on without a pause, several rounds in each of your answers, and you do not write done for it. Only what runs by itself once it is started (music, a film) you just start, and write done.';
/** When it writes done all the same, after some rounds ("Stopped.", which nobody had said). Once for each round of new steps: who has done nothing since then may end it. */
const ON = '(Not the end yet: the user ends this themselves, and they have not said stop. Go on with the next rounds, several in one answer. Only when it runs by itself now, or cannot go on, write done once again.)';
module.exports = { endless, told: (said) => (endless(said) ? TOLD : ''), ON };
