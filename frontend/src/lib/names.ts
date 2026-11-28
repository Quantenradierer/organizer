const words = {
  de: {
    adjectives: [
      ["Blauer", "Blaue", "Blaues"],
      ["Roter", "Rote", "Rotes"],
      ["Grüner", "Grüne", "Grünes"],
      ["Flinker", "Flinke", "Flinkes"],
      ["Kluger", "Kluge", "Kluges"],
      ["Mutiger", "Mutige", "Mutiges"],
      ["Stiller", "Stille", "Stilles"],
      ["Fröhlicher", "Fröhliche", "Fröhliches"],
      ["Goldener", "Goldene", "Goldenes"],
      ["Wilder", "Wilde", "Wildes"],
    ],
    // [noun, gender index: 0 = m, 1 = f, 2 = n]
    nouns: [
      ["Fuchs", 0],
      ["Igel", 0],
      ["Dachs", 0],
      ["Otter", 0],
      ["Eule", 1],
      ["Katze", 1],
      ["Möwe", 1],
      ["Biene", 1],
      ["Reh", 2],
      ["Eichhörnchen", 2],
      ["Pony", 2],
      ["Zebra", 2],
    ] as [string, number][],
  },
  en: {
    adjectives: ["Blue", "Red", "Green", "Swift", "Clever", "Brave", "Quiet", "Happy", "Golden", "Wild"],
    nouns: [
      "Fox",
      "Hedgehog",
      "Badger",
      "Otter",
      "Owl",
      "Cat",
      "Gull",
      "Bee",
      "Deer",
      "Squirrel",
      "Pony",
      "Zebra",
    ],
  },
};

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;

export function randomDisplayName(language: string): string {
  if (language.startsWith("en")) {
    return `${pick(words.en.adjectives)} ${pick(words.en.nouns)}`;
  }
  const [noun, gender] = pick(words.de.nouns);
  return `${pick(words.de.adjectives)[gender]} ${noun}`;
}
