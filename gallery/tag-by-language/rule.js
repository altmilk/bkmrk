// The tag for each language. Add en: "english" to tag English too, or delete an entry to leave its language untagged.
const TAGS = {
  de: "german",
  es: "spanish",
  fr: "french",
  it: "italian",
  nl: "dutch",
  pl: "polish",
  pt: "portuguese",
  sv: "swedish",
  ja: "japanese",
  ko: "korean",
  ru: "russian",
  uk: "ukrainian",
  zh: "chinese",
};
// The fewest words the page's text needs before the rule guesses.
const MIN_WORDS = 60;

export default (bookmark) => {
  const known = Object.values(TAGS);
  if (bookmark.tags.some((tag) => known.includes(tag))) return;
  const tag = TAGS[languageOf(bookmark.text.slice(0, 20000))];
  if (tag !== undefined) return { addTags: [tag] };
};

// Short words each language uses often. The rule never tags the ones TAGS leaves out, but knowing them keeps it from taking Danish for Swedish or Catalan for Spanish.
const COMMON = {
  en: "the of and to in is that for it with was as are on be this by from",
  de: "der die und das ist nicht ein eine den mit von zu auf für im dem sich des in als wurde",
  es: "de la que el en y los se del las un por con una su para es al lo como más",
  fr: "de la le et les des en un une du que est dans qui par au sur pour pas plus il",
  it: "di il che la e in un è per del una della non con le da si dei nel al sono",
  nl: "de het een van en in dat is niet op te zijn voor met aan ook door werd bij",
  pl: "i w na z się do nie jest że to od przez oraz jako po ich był jak a o",
  pt: "de a o e do da em que um no com uma para os na por mais foi dos não as",
  sv: "och att det som en är av för på med den till inte har ett om från i de",
  da: "og at det som en er af for på med den til ikke har et om fra i de",
  no: "og at det som en er av for på med den til ikke har et om fra i de",
  ca: "de la i el en va a del que amb per les és un una els al es dels seva",
  gl: "de a o e do da en que un no unha con para os na por máis foi dos non as",
  oc: "de la que lo e los en un es per dins una del amb dels las al son se",
  ro: "de și în a la din cu pe o că un care al este fost mai sunt pentru nu",
  cs: "a v se na je že s z do to by jako byl které pro ve jeho od i o",
  af: "die van en in is het n wat nie te vir op met dat was deur sy om",
};

function languageOf(text) {
  const letters = count(text, /\p{L}/gu);
  if (letters < MIN_WORDS * 3) return;
  const share = (script) => count(text, script) / letters;
  if (share(/\p{Script=Hangul}/gu) > 0.5) return "ko";
  const kana = share(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const han = share(/\p{Script=Han}/gu);
  if (kana > 0.2 && kana + han > 0.6) return "ja";
  if (han > 0.6 && kana < 0.02) return "zh";
  if (share(/\p{Script=Cyrillic}/gu) > 0.7) return cyrillic(share);
  if (share(/\p{Script=Latin}/gu) > 0.9) return latin(text);
}

// Letters that only one of the two languages uses; other languages in this script have too little of both.
function cyrillic(share) {
  const russian = share(/[ыэё]/giu);
  const ukrainian = share(/[їєґ]/giu);
  if (russian > 0.01 && ukrainian === 0 && share(/[іўәөүұқғңһ]/giu) < 0.001) return "ru";
  if (ukrainian > 0.004 && russian < 0.001) return "uk";
}

// The language whose common words cover the most of the text, when it's well ahead of the next. A word that several languages use counts for less.
function latin(text) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < MIN_WORDS) return;
  const languages = Object.keys(COMMON).map((language) => ({ language, common: new Set(COMMON[language].split(" ")), score: 0 }));
  for (const word of words) {
    const using = languages.filter(({ common }) => common.has(word));
    for (const language of using) language.score += 1 / using.length / words.length;
  }
  languages.sort((a, b) => b.score - a.score);
  const [first, second] = languages;
  if (first.score >= 0.07 && first.score >= second.score * 1.5) return first.language;
}

function count(text, pattern) {
  return (text.match(pattern) ?? []).length;
}
