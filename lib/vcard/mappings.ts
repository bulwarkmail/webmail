/** How vCard types, labels and vendor properties map onto JSContact (RFC 9553) values. */

/** The entry of a table for a word from a file: only its own, not what every object has ("constructor"). */
function known<T>(table: Record<string, T>, word: string): T | undefined {
  return Object.hasOwn(table, word) ? table[word] : undefined;
}

const VCARD_SEX_TO_GENDER: Record<string, string> = {
  M: "masculine",
  F: "feminine",
  O: "other",
  N: "none",
  U: "unknown",
};

const GENDER_TO_VCARD_SEX: Record<string, string> = {
  masculine: "M",
  feminine: "F",
  other: "O",
  none: "N",
  unknown: "U",
};

export function vcardSexToGrammaticalGender(sex: string): string {
  return known(VCARD_SEX_TO_GENDER, sex.toUpperCase()) || sex.toLowerCase();
}

export function grammaticalGenderToVcardSex(gender: string): string {
  return known(GENDER_TO_VCARD_SEX, gender.toLowerCase()) || "";
}

// Non-standard IM / social properties emitted by Outlook, Thunderbird,
// Android, Apple and the various web exporters. All of them carry a handle or
// a profile URI, which maps onto an RFC 9553 OnlineService.
export const X_ONLINE_SERVICES: Record<string, string> = {
  "X-AIM": "AIM",
  "X-ICQ": "ICQ",
  "X-JABBER": "Jabber",
  "X-MSN": "MSN",
  "X-MS-IMADDRESS": "Skype",
  "X-YAHOO": "Yahoo",
  "X-SKYPE": "Skype",
  "X-SKYPE-USERNAME": "Skype",
  "X-GADUGADU": "Gadu-Gadu",
  "X-GROUPWISE": "GroupWise",
  "X-GOOGLE-TALK": "Google Talk",
  "X-GOOGLETALK": "Google Talk",
  "X-TWITTER": "Twitter",
  "X-MASTODON": "Mastodon",
  "X-MATRIX": "Matrix",
  "X-TELEGRAM": "Telegram",
  "X-SIGNAL": "Signal",
  "X-DISCORD": "Discord",
  "X-QQ": "QQ",
  "X-WECHAT": "WeChat",
  "X-FACEBOOK": "Facebook",
  "X-INSTAGRAM": "Instagram",
  "X-LINKEDIN": "LinkedIn",
};

// Free-form relation labels (Apple X-ABRELATEDNAMES, X-SPOUSE / X-MANAGER /
// X-ASSISTANT, Android relation codes) mapped onto RFC 9553 relation types.
const RELATION_LABELS: Record<string, string> = {
  spouse: "spouse",
  wife: "spouse",
  husband: "spouse",
  partner: "sweetheart",
  "domestic partner": "sweetheart",
  friend: "friend",
  child: "child",
  son: "child",
  daughter: "child",
  parent: "parent",
  father: "parent",
  mother: "parent",
  brother: "sibling",
  sister: "sibling",
  sibling: "sibling",
  relative: "kin",
  assistant: "colleague",
  manager: "colleague",
  colleague: "colleague",
  "referred by": "contact",
};

// ContactsContract.CommonDataKinds.Relation type codes.
const ANDROID_RELATION_TYPES: Record<string, string> = {
  "1": "assistant", "2": "brother", "3": "child", "4": "domestic partner",
  "5": "father", "6": "friend", "7": "manager", "8": "mother", "9": "parent",
  "10": "partner", "11": "referred by", "12": "relative", "13": "sister",
  "14": "spouse",
};

// ContactsContract.CommonDataKinds.Event type codes (0 = custom).
const ANDROID_EVENT_KINDS: Record<string, "birth" | "wedding" | "other"> = {
  "1": "wedding", "2": "other", "3": "birth",
};

export function relationFromLabel(label: string): string | undefined {
  return known(RELATION_LABELS, label.trim().toLowerCase());
}

/** The relation an Android type code stands for. */
export function androidRelation(code: string | undefined): string | undefined {
  return relationFromLabel(known(ANDROID_RELATION_TYPES, code ?? "") ?? "");
}

/** The anniversary an Android event code stands for. */
export function androidEventKind(code: string | undefined): "birth" | "wedding" | "other" {
  return known(ANDROID_EVENT_KINDS, code ?? "") ?? "other";
}

export function anniversaryKindFromLabel(label: string | undefined): "birth" | "wedding" | "other" {
  const l = (label || "").toLowerCase();
  if (l.includes("birth")) return "birth";
  if (l.includes("anniversary") || l.includes("wedding")) return "wedding";
  return "other";
}

// vCard TEL types (RFC 6350 §6.4.1, RFC 7852) and the RFC 9553 phone features
// they stand for: vCard calls a mobile phone "cell", JSContact "mobile".
// MOBILE is no vCard type, but Bulwark's own exports used to write it.
const TEL_TYPE_TO_PHONE_FEATURE: Record<string, string> = {
  CELL: "mobile",
  MOBILE: "mobile",
  VOICE: "voice",
  FAX: "fax",
  PAGER: "pager",
  VIDEO: "video",
  TEXT: "text",
  TEXTPHONE: "textphone",
  "MAIN-NUMBER": "main-number",
};

// The contact form stored mobile phones as "cell" before it used "mobile".
const PHONE_FEATURE_TO_TEL_TYPE: Record<string, string> = {
  mobile: "CELL",
  cell: "CELL",
  voice: "VOICE",
  fax: "FAX",
  pager: "PAGER",
  video: "VIDEO",
  text: "TEXT",
  textphone: "TEXTPHONE",
  "main-number": "MAIN-NUMBER",
};

export function typeToPhoneFeatures(typeStr: string | undefined): Record<string, boolean> | undefined {
  if (!typeStr) return undefined;
  const types = typeStr.toUpperCase().split(",");
  const features: Record<string, boolean> = {};
  for (const t of types) {
    const feature = known(TEL_TYPE_TO_PHONE_FEATURE, t);
    if (feature) features[feature] = true;
  }
  return Object.keys(features).length > 0 ? features : undefined;
}

export function phoneFeaturesToTypes(features: Record<string, boolean> | undefined): string[] {
  const types = new Set<string>();
  for (const [feature, on] of Object.entries(features || {})) {
    if (!on) continue;
    const type = known(PHONE_FEATURE_TO_TEL_TYPE, feature.toLowerCase());
    if (type) {
      types.add(type);
    } else if (/^x-[a-z0-9-]+$/i.test(feature)) {
      // RFC 6350 allows x-name TYPE values; anything else is not a TEL type.
      types.add(feature.toUpperCase());
    }
  }
  return [...types];
}

export function typeToContext(typeStr: string | undefined): Record<string, boolean> | undefined {
  if (!typeStr) return undefined;
  const types = typeStr.toUpperCase().split(",");
  const ctx: Record<string, boolean> = {};
  if (types.includes("WORK")) ctx.work = true;
  if (types.includes("HOME")) ctx.private = true;
  if (!ctx.work && !ctx.private) return undefined;
  return ctx;
}

/** The TYPE words that name the value itself, without work, home and pref: a service, a format, a label. */
export function ownTypes(typeStr: string | undefined): string | undefined {
  return typeStr?.split(",").filter((t) => !/^\s*(work|home|pref)?\s*$/i.test(t)).join(",") || undefined;
}

export function contextToType(contexts: Record<string, boolean> | undefined): string {
  if (!contexts) return "";
  if (contexts.work) return "WORK";
  if (contexts.private) return "HOME";
  return "";
}
