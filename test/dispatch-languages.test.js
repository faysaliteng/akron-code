'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 60 rounds (5 Dec 2026): the dispatcher's rules read only English. With Swarm on,
// "Zbuduj kompletny sklep internetowy …" (Polish) and "Erstelle eine komplette Buchungsplattform
// mit …" (German) went to a FAST model, not even a coding one. The app ships eight UI languages
// (ar, bn, de, en, es, fr, hi, zh-CN): in each of them (and in Polish) a complete build reaches a
// Supervisor and a team, a simple build one coding model, and a how-to question stays with one
// model. Text the rules cannot read that may be work never falls to a fast model.
const test = require('node:test');
const assert = require('node:assert/strict');
const dsp = require('../electron/dispatch');
const tr = require('../electron/task-router');
const sw = require('../electron/swarm');
const langs = require('../electron/dispatch-languages');
const tiny = require('../electron/tiny-advice');

const decide = (text, swarmOn = true, planMode = false) => dsp.decide({
  text,
  score: tr.scorePromptComplexity(text, [{ role: 'user', content: text }]),
  swarmOn,
  trivial: sw.isTrivialConversationalPrompt(text),
  smallTeamGoal: text.length < 600 && sw.isSmallTeamGoal(text, { maxFiles: 4 }),
  planMode,
});

const CASES = {
  de: {
    complex: ['Baue einen vollständigen Onlineshop mit Warenkorb, Bezahlung und Kundenkonten.', 'Ich möchte eine komplette Plattform für Vereine mit Mitgliederverwaltung.'],
    simple: ['Erstelle eine Landingpage für mein Café.', 'Schreibe eine kleine App für meine Einkaufsliste.'],
    howTo: ['Wie baue ich eine komplette Buchungsplattform?', 'Was ist der beste Weg, eine vollständige Webseite zu erstellen?'],
  },
  pl: {
    complex: ['Stwórz pełną platformę do rezerwacji wizyt z płatnościami i panelem administratora.', 'Chcę kompletną aplikację do zarządzania magazynem.'],
    simple: ['Stwórz stronę docelową dla mojej kawiarni.', 'Napisz prostą aplikację z listą zakupów.'],
    howTo: ['Jak zbudować kompletny sklep internetowy?', 'W jaki sposób stworzyć pełną platformę do rezerwacji?'],
  },
  es: {
    complex: ['Crea una plataforma completa de reservas con pagos, calendario y panel de administración.', 'Quiero una tienda online completa con carrito y pagos.'],
    simple: ['Crea una landing page para mi cafetería.', 'Haz una aplicación sencilla de lista de tareas.'],
    howTo: ['¿Cómo construyo una plataforma completa de reservas?', 'Cómo crear un sitio web completo para mi empresa'],
  },
  fr: {
    complex: ['Construis un site e-commerce complet avec panier, paiement et espace d\'administration.', 'Je veux une application complète de gestion de stock pour mon entreprise.'],
    simple: ['Crée une landing page pour mon café.', 'Fais une petite application de liste de courses.'],
    howTo: ['Comment construire un site e-commerce complet ?', 'Quelle est la meilleure façon de créer une plateforme complète ?'],
  },
  ar: {
    complex: ['أنشئ منصة حجز متكاملة مع المدفوعات ولوحة تحكم للمشرف.', 'أريد متجرا إلكترونيا كاملا مع سلة مشتريات ودفع.'],
    simple: ['أنشئ صفحة هبوط لمقهاي.', 'اكتب تطبيقا بسيطا لقائمة المهام.'],
    howTo: ['كيف أبني منصة حجز متكاملة؟', 'ما هي أفضل طريقة لإنشاء موقع كامل؟'],
  },
  bn: {
    complex: ['পেমেন্ট এবং অ্যাডমিন প্যানেল সহ একটি সম্পূর্ণ ই-কমার্স ওয়েবসাইট তৈরি করো।', 'আমার ক্লিনিকের জন্য একটি পূর্ণাঙ্গ বুকিং প্ল্যাটফর্ম বানিয়ে দাও।'],
    simple: ['আমার ক্যাফের জন্য একটি ল্যান্ডিং পেজ তৈরি করো।', 'একটি ছোট টু-ডু অ্যাপ বানাও।'],
    howTo: ['আমি কীভাবে একটি সম্পূর্ণ ই-কমার্স ওয়েবসাইট তৈরি করব?', 'কিভাবে একটি পূর্ণাঙ্গ বুকিং প্ল্যাটফর্ম বানানো যায়?'],
  },
  hi: {
    complex: ['भुगतान और एडमिन पैनल के साथ एक पूरी ई-कॉमर्स वेबसाइट बनाओ।', 'मेरे क्लिनिक के लिए एक संपूर्ण बुकिंग प्लेटफ़ॉर्म बनाइए।'],
    simple: ['मेरे कैफ़े के लिए एक लैंडिंग पेज बनाओ।', 'एक छोटा टू-डू ऐप बनाओ।'],
    howTo: ['मैं एक पूरी ई-कॉमर्स वेबसाइट कैसे बनाऊं?', 'एक संपूर्ण बुकिंग प्लेटफ़ॉर्म कैसे बनाया जाता है?'],
  },
  zh: {
    complex: ['构建一个完整的电商平台，包括购物车、支付和后台管理。', '帮我开发一个功能齐全的在线预约系统。'],
    simple: ['为我的咖啡店做一个落地页。', '写一个简单的待办事项应用。'],
    howTo: ['如何构建一个完整的电商平台？', '我该怎么开发一个完整的预约系统？'],
  },
};

for (const [lang, c] of Object.entries(CASES)) {
  test(`${lang}: a complete / full / complex build goes to a Supervisor and a team with Swarm on`, () => {
    for (const t of c.complex) {
      const d = decide(t);
      assert.equal(d.plan, 'team', `${t}: ${d.plan} (${d.reason})`);
      assert.match(d.reason, /a complex build with Swarm on/, t);
      // Swarm off or plan mode: one coding model, never a fast one.
      assert.equal(decide(t, false).plan, 'solo', `Swarm off: ${t}`);
      assert.notEqual(decide(t, true, true).plan, 'team', `plan mode: ${t}`);
      assert.notEqual(decide(t, true, true).tier, 'fast', `plan mode: ${t}`);
    }
  });

  test(`${lang}: a simple build goes to one coding model`, () => {
    for (const t of c.simple) {
      for (const on of [true, false]) {
        const d = decide(t, on);
        assert.equal(d.plan, 'solo', `${t} (Swarm ${on ? 'on' : 'off'}): ${d.plan} (${d.reason})`);
        assert.equal(d.tier, 'coder', t);
      }
    }
  });

  test(`${lang}: a question about how to build something stays with one model`, () => {
    for (const t of c.howTo) {
      const d = decide(t);
      assert.notEqual(d.plan, 'team', `${t}: ${d.reason}`);
    }
  });
}

test('the observed cases: a Polish and a German complete build reach the team, never a fast model', () => {
  for (const t of [
    'Zbuduj kompletny sklep internetowy z koszykiem, płatnościami i panelem administratora.',
    'Erstelle eine komplette Buchungsplattform mit Kalender, Online-Zahlung und Admin-Bereich.',
  ]) {
    const d = decide(t);
    assert.equal(d.plan, 'team', `${t}: ${d.plan} (${d.reason})`);
    const off = decide(t, false);
    assert.equal(off.plan, 'solo', `Swarm off: ${t}`);
    assert.equal(off.tier, 'coder', `Swarm off: ${t}`);
    assert.equal(off.floor, 'coder', `Swarm off: ${t}`);
  }
});

test('one-job signs in other languages keep a complete build with one model', () => {
  for (const t of [
    'Behebe den Fehler im kompletten Onlineshop.',                  // a fix
    'Napraw błąd w kompletnym sklepie internetowym.',              // a fix
    'Crea una página única completa para mi restaurante.',         // a single page
    '修复完整的电商平台里的支付错误。',                                  // a fix
  ]) assert.notEqual(decide(t).plan, 'team', t);
});

test('safety net: text the rules cannot read that may be work gets a coding model, not a fast one', () => {
  for (const t of [
    'Przeanalizuj ten raport sprzedaży i przygotuj podsumowanie dla zarządu na jutro.',
    'Fasse bitte die wichtigsten Punkte aus dem Protokoll von gestern zusammen und schick sie mir.',
    '请帮我把这些客户反馈整理成一份详细的报告，并按主题分类。',
    'Сделай полноценный интернет-магазин с корзиной, оплатой и админкой.',   // Russian: no rules, non-Latin script
    'このアプリにログイン機能とユーザー登録の画面を追加してください。',              // Japanese
  ]) {
    const d = decide(t);
    assert.notEqual(d.tier, 'fast', `${t}: ${d.plan} (${d.reason})`);
    assert.ok(d.plan === 'solo' || d.plan === 'team', `${t}: ${d.plan}`);
  }
});

test('a short greeting or question in any language may still use a fast model', () => {
  for (const t of ['Hallo, wie geht\'s?', '¡Hola! ¿Qué tal?', 'Bonjour !', 'Cześć!', 'مرحبا، كيف حالك؟', 'নমস্কার', 'नमस्ते, आप कैसे हैं?', '你好', 'Was ist die Hauptstadt von Frankreich?']) {
    const d = decide(t);
    assert.ok(d.plan === 'solo-small' || d.plan === 'chat', `${t}: ${d.plan} (${d.reason})`);
  }
});

test('English text is not read by the other-language rules (English behaviour unchanged)', () => {
  for (const t of [
    'Build a complete e-commerce website with cart and payments.',
    'How do I build a full-stack app with Next.js?',
    'What is the capital of France?',
    'Create a landing page for my cafe.',
    'Explain the machine learning system in simple words please.',
    'hi',
  ]) assert.equal(langs.read(t), null, t);
  assert.equal(langs.isForeign('Erstelle eine komplette Buchungsplattform'), true);
  assert.equal(langs.isForeign('Zbuduj kompletny sklep internetowy'), true);
});

test('unicode word edges: accented and non-Latin words are whole words', () => {
  // "vollständige" is one word ("\b" would end it at "ä"); a product inside a German compound counts.
  assert.equal(langs.read('Baue eine vollständige Buchungsplattform.').scale, true);
  // Arabic "بناءً على" means "based on", not "build".
  assert.equal(langs.read('بناءً على طلبك، هذا هو الموقع.').build, false);
  // A dot inside a name does not end the sentence.
  assert.equal(langs.sentences('Erstelle eine komplette Next.js App. Danke!').length, 2);
});

test('Akron Tiny never moves a coding-model floor to a fast model', () => {
  const rules = decide('Przeanalizuj ten raport sprzedaży i przygotuj podsumowanie dla zarządu na jutro.');
  assert.equal(rules.floor, 'coder');
  const env = { AKRON_TINY_ACT: '1' };
  assert.equal(tiny.advise(rules, 'x', { guess: { plan: 'solo-small', p: 0.99 }, env }).plan, 'solo');
  assert.equal(tiny.advise(rules, 'x', { guess: { plan: 'chat', p: 0.99 }, env }).plan, 'solo');
  assert.equal(tiny.advise(rules, 'x', { guess: { plan: 'solo-strong', p: 0.99 }, env }).plan, 'solo-strong');
});
