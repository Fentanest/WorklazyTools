export const FULL_CHARSETS = {
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lower: "abcdefghijklmnopqrstuvwxyz",
  number: "0123456789",
  symbol: "!@#$%^&*()-_=+[]{}?",
} as const;

export const AMBIGUOUS_CHARS = "0O1lI";

export function getCharsets(excludeAmbiguous: boolean) {
  const filter = (source: string) => excludeAmbiguous
    ? Array.from(source).filter((char) => !AMBIGUOUS_CHARS.includes(char)).join("")
    : source;
  return {
    upper: filter(FULL_CHARSETS.upper),
    lower: filter(FULL_CHARSETS.lower),
    number: filter(FULL_CHARSETS.number),
    symbol: filter(FULL_CHARSETS.symbol),
  };
}

/**
 * Built-in everyday English word list for offline passphrase generation.
 * 240 distinct words give about 7.9 bits of entropy per word before separators/digits.
 */
export const PASSPHRASE_WORDS: readonly string[] = [
  "anchor", "apple", "apply", "arena", "arrow", "atlas", "autumn", "azure",
  "badge", "baker", "basic", "beacon", "beach", "berry", "birch", "blade",
  "blanket", "blossom", "blue", "board", "bonus", "border", "bottle", "boulder",
  "branch", "brave", "breeze", "brick", "bridge", "bright", "brook", "brush",
  "bubble", "bucket", "cabin", "cable", "cactus", "candle", "canyon", "canvas",
  "carpet", "cedar", "center", "chalk", "charm", "cherry", "circle", "citron",
  "cliff", "cloud", "clover", "coast", "cobalt", "comet", "copper", "coral",
  "cotton", "cradle", "crane", "creek", "crisp", "crown", "crystal", "current",
  "daisy", "dancer", "dawn", "delta", "diner", "dolphin", "domain", "dragon",
  "drift", "dune", "eagle", "echo", "ember", "engine", "explorer", "fabric",
  "falcon", "fable", "feather", "fence", "fern", "field", "finch", "flame",
  "flavor", "flint", "floral", "forest", "fountain", "fox", "frost", "garden",
  "garnet", "gateway", "glacier", "glade", "glance", "globe", "gorge", "grain",
  "grape", "gravel", "grove", "harbor", "hazel", "hearth", "heron", "hill",
  "honey", "horizon", "island", "ivory", "jacket", "jasper", "jewel", "journey",
  "kernel", "kettle", "kingdom", "ladder", "lagoon", "lantern", "laurel", "ledge",
  "lemon", "lilac", "linen", "lobster", "maple", "marble", "marsh", "meadow",
  "melody", "mercury", "meteor", "mint", "mirror", "molten", "monsoon", "mosaic",
  "moss", "mountain", "mulberry", "mustard", "nectar", "needle", "nest", "nimbus",
  "notebook", "oasis", "ocean", "olive", "onyx", "orchid", "otter", "paddle",
  "palace", "palm", "panther", "paper", "pebble", "pepper", "petal", "pillar",
  "pine", "planet", "plaza", "plume", "pocket", "poplar", "prairie", "prism",
  "quartz", "quiver", "rabbit", "radish", "rainbow", "raven", "reef", "ribbon",
  "ridge", "river", "robin", "rocket", "rose", "ruby", "saddle", "saffron",
  "sail", "sakura", "salmon", "sand", "sapphire", "saturn", "scarf", "scroll",
  "sequoia", "shadow", "shell", "shelter", "signal", "silver", "sketch", "slate",
  "snow", "solar", "spark", "sparrow", "spice", "spiral", "spring", "spruce",
  "star", "stone", "storm", "stream", "summit", "sunset", "swan", "temple",
  "thistle", "thunder", "timber", "tulip", "tundra", "valley", "velvet", "violet",
  "voyage", "walnut", "willow", "window", "winter", "wonder", "wood", "zenith",
];

export type PassphraseSeparator = "-" | "_" | "." | " ";

export interface PassphraseOptions {
  wordCount: number;
  separator: PassphraseSeparator;
  capitalize: boolean;
  includeNumber: boolean;
}

export function generatePassword(length: number, groups: string[]) {
  if (!groups.length) return "";
  const all = groups.join("");
  const output = groups.map((group) => secureCharacter(group));
  while (output.length < length) output.push(secureCharacter(all));
  for (let index = output.length - 1; index > 0; index -= 1) {
    const other = secureIndex(index + 1);
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output.slice(0, length).join("");
}

export function generatePassphrase(options: PassphraseOptions): string {
  const count = Math.min(8, Math.max(3, Math.round(options.wordCount)));
  const words = Array.from({ length: count }, () => {
    const word = PASSPHRASE_WORDS[secureIndex(PASSPHRASE_WORDS.length)];
    return options.capitalize ? word.charAt(0).toUpperCase() + word.slice(1) : word;
  });
  if (options.includeNumber) words.push(String(secureIndex(100)).padStart(2, "0"));
  return words.join(options.separator);
}

export function secureCharacter(source: string) { return source[secureIndex(source.length)]; }

export function secureIndex(max: number) {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const array = new Uint32Array(1);
  do crypto.getRandomValues(array); while (array[0] >= limit);
  return array[0] % max;
}
