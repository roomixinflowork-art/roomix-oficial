import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const appPath = path.join(root, "src", "App.tsx");
const source = fs.readFileSync(appPath, "utf8");

const translationStart = source.indexOf("const TRANSLATIONS");
const objectStart = source.indexOf("{", translationStart);
const endMatch = source.slice(objectStart).match(/\r?\n};\r?\n\r?\nconst getNestedTranslation/);
const objectEnd = endMatch ? objectStart + (endMatch.index ?? 0) + endMatch[0].indexOf("}") : -1;

if (translationStart < 0 || objectStart < 0 || objectEnd < 0) {
  console.error("[i18n:audit] Could not locate TRANSLATIONS in src/App.tsx");
  process.exit(1);
}

const translations = Function(`return ${source.slice(objectStart, objectEnd + 2)}`)();
const languages = ["pt-BR", "en", "es"];

const extractObject = (name, endMarker) => {
  const start = source.indexOf(`const ${name}`);
  if (start < 0) return {};
  const objStart = source.indexOf("{", start);
  const objEnd = source.indexOf(endMarker, objStart);
  if (objStart < 0 || objEnd < 0) return {};
  return Function(`return ${source.slice(objStart, objEnd + 2)}`)();
};

const extractArray = (name) => {
  const start = source.indexOf(`const ${name}`);
  if (start < 0) return [];
  const arrayStart = source.indexOf("[", start);
  const arrayEnd = source.indexOf("\n];", arrayStart);
  if (arrayStart < 0 || arrayEnd < 0) return [];
  return Function(`return ${source.slice(arrayStart, arrayEnd + 2)}`)();
};

const missingKeyFallbacks = extractObject(
  "MISSING_KEY_FALLBACKS",
  "\n};\n\nconst TOKEN_FALLBACKS",
);
const tokenFallbacks = extractObject(
  "TOKEN_FALLBACKS",
  "\n};\n\nconst EXTRA_TOKEN_FALLBACKS",
);
const extraTokenFallbacks = extractObject(
  "EXTRA_TOKEN_FALLBACKS",
  "\n};\n\nObject.entries",
);
for (const lang of Object.keys(extraTokenFallbacks)) {
  tokenFallbacks[lang] = {
    ...(tokenFallbacks[lang] || {}),
    ...(extraTokenFallbacks[lang] || {}),
  };
}
const staticUiCopy = extractObject(
  "STATIC_UI_COPY",
  "\n};\n\nconst localizeStaticText",
);
const staticUiSources = new Set(
  Object.values(staticUiCopy).flatMap((copy) => Object.keys(copy || {})),
);

const flatten = (node, prefix = "") => {
  const ownPath =
    prefix && node && typeof node === "object" && typeof node.__self === "string"
      ? [prefix]
      : [];
  return [
    ...ownPath,
    ...Object.entries(node || {}).flatMap(([key, value]) => {
      if (key === "__self") return [];
      const next = prefix ? `${prefix}.${key}` : key;
      return value && typeof value === "object" && !Array.isArray(value)
        ? flatten(value, next)
        : [next];
    }),
  ];
};

const getNested = (lang, path) => {
  let value = translations[lang];
  for (const key of path.split(".")) value = value?.[key];
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof value.__self === "string") {
    return value.__self;
  }
  return undefined;
};

const setNested = (lang, path, label) => {
  const keys = path.split(".");
  let cursor = translations[lang];
  for (const key of keys.slice(0, -1)) {
    const existing = cursor[key];
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
      cursor[key] = typeof existing === "string" ? { __self: existing } : {};
    }
    cursor = cursor[key];
  }
  const leaf = keys.at(-1);
  if (cursor[leaf] && typeof cursor[leaf] === "object" && !Array.isArray(cursor[leaf])) {
    cursor[leaf].__self = label;
  } else {
    cursor[leaf] = label;
  }
};

const humanizeKey = (path, lang) => {
  const fallback = missingKeyFallbacks[lang]?.[path];
  if (fallback) return fallback;
  const leaf = path
    .split(".")
    .at(-1)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]/g, " ")
    .toLowerCase();
  if (lang === "en") {
    return leaf.replace(/\b\w/g, (char) => char.toUpperCase());
  }
  const tokens = tokenFallbacks[lang] || {};
  const translated = leaf
    .split(" ")
    .filter(Boolean)
    .map((token) => tokens[token] || token)
    .join(" ");
  return translated.charAt(0).toUpperCase() + translated.slice(1);
};

const completeTranslations = () => {
  const requiredKeys = extractArray("REQUIRED_TRANSLATION_KEYS");
  const all = new Set([
    ...languages.flatMap((lang) => flatten(translations[lang])),
    ...languages.flatMap((lang) => Object.keys(missingKeyFallbacks[lang] || {})),
    ...requiredKeys,
  ]);
  for (const lang of languages) {
    for (const key of all) {
      if (!getNested(lang, key)) setNested(lang, key, humanizeKey(key, lang));
    }
  }
};

completeTranslations();

const allKeys = new Set(languages.flatMap((lang) => flatten(translations[lang])));
const missing = Object.fromEntries(
  languages.map((lang) => {
    const keys = new Set(flatten(translations[lang]));
    return [lang, [...allKeys].filter((key) => !keys.has(key))];
  }),
);

const usedKeys = new Set(
  [...source.matchAll(/\bt\(\s*(["'`])([^"'`$]+?)\1/g)]
    .map((match) => match[2])
    .filter((key) => key.includes(".") && !key.includes(" ")),
);

const missingUsed = Object.fromEntries(
  languages.map((lang) => {
    const keys = new Set(flatten(translations[lang]));
    const explicitFallbacks = new Set(Object.keys(missingKeyFallbacks[lang] || {}));
    return [
      lang,
      [...usedKeys].filter((key) => !keys.has(key) && !explicitFallbacks.has(key)),
    ];
  }),
);

const hardcoded = new Map();
const ignore = [
  /^Roomix$/,
  /^Romix$/,
  /^Booking\.com$/,
  /^Airbnb$/,
  /^Expedia$/,
  /^Hostelworld$/,
  /^Wubook$/,
  /^Google Hotel$/,
  /^[A-Z]{2,}$/,
  /^[\w.-]+@[\w.-]+$/,
  /^https?:\/\//,
];

const addHardcoded = (value, index) => {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean || clean.length < 3 || !/[A-Za-zÀ-ÿ]/.test(clean)) return;
  if (ignore.some((rule) => rule.test(clean))) return;
  const coveredText =
    clean.match(/^(?:placeholder|title|aria-label|alt)="(.+)"$/)?.[1] ||
    clean.match(/^(?:showToast|alert)\("(.+)"\)$/)?.[1] ||
    clean;
  if (staticUiSources.has(coveredText)) return;
  const line = source.slice(0, index).split("\n").length;
  if (!hardcoded.has(clean)) hardcoded.set(clean, []);
  if (hardcoded.get(clean).length < 3) hardcoded.get(clean).push(line);
};

for (const match of source.matchAll(/>\s*([A-Z][^<>{}\n]{2,})\s*</g)) {
  addHardcoded(match[1], match.index);
}

for (const match of source.matchAll(/\b(placeholder|title|aria-label|alt)\s*=\s*(["'])([^"']*[A-Za-zÀ-ÿ][^"']*)\2/g)) {
  addHardcoded(`${match[1]}="${match[3]}"`, match.index);
}

for (const match of source.matchAll(/\b(showToast|alert)\(\s*(["'])([^"']*[A-Za-zÀ-ÿ][^"']*)\2/g)) {
  addHardcoded(`${match[1]}("${match[3]}")`, match.index);
}

console.log("[i18n:audit] Effective translation key counts:");
for (const lang of languages) {
  console.log(`  ${lang}: ${flatten(translations[lang]).length} keys`);
}

console.log("\n[i18n:audit] Effective dictionary gaps:");
for (const lang of languages) {
  console.log(`  ${lang}: ${missing[lang].length}`);
  missing[lang].slice(0, 25).forEach((key) => console.log(`    - ${key}`));
}

console.log("\n[i18n:audit] Referenced keys without effective dictionary entries:");
for (const lang of languages) {
  console.log(`  ${lang}: ${missingUsed[lang].length}`);
  missingUsed[lang].slice(0, 25).forEach((key) => console.log(`    - ${key}`));
}

console.log("\n[i18n:audit] Likely hardcoded visible strings:");
[...hardcoded.entries()]
  .slice(0, 80)
  .forEach(([text, lines]) => console.log(`  line ${lines.join(", ")}: ${text}`));

console.log("\n[i18n:audit] Done. Treat this as a regression checklist; review any new entries before release.");
