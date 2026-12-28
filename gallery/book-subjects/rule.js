// The tag for a novel's genre, by how Open Library's subject starts, such as "Fiction, science fiction, general".
const FICTION = {
  "fiction, science fiction": "science-fiction",
  "fiction, fantasy": "fantasy",
  "fiction, mystery & detective": "mystery",
  "fiction, thrillers": "thriller",
  "fiction, horror": "horror",
  "fiction, romance": "romance",
  "fiction, historical": "historical-fiction",
};
// The tag for each whole subject of a book that isn't fiction.
const NONFICTION = {
  biography: "biography",
  history: "history",
  "computer programming": "programming",
  cooking: "cooking",
  mathematics: "math",
  philosophy: "philosophy",
  physics: "physics",
};

export default async (bookmark) => {
  if (bookmark.type !== "book" || !bookmark.details.isbn) return;
  // A book with one of these tags has been sorted already.
  const tags = [...Object.values(FICTION), ...Object.values(NONFICTION)];
  if (bookmark.tags.some((tag) => tags.includes(tag))) return;
  const subjects = (await subjectsOf(bookmark.details.isbn)).map((subject) => subject.toLowerCase());
  const fiction = subjects.some((subject) => /^fiction\b/.test(subject));
  const matches = fiction
    ? Object.keys(FICTION).filter((start) => subjects.some((subject) => subject.startsWith(start)))
    : Object.keys(NONFICTION).filter((name) => subjects.includes(name));
  const added = matches.map((name) => (fiction ? FICTION : NONFICTION)[name]);
  if (added.length > 0) return { addTags: added };
};

async function subjectsOf(isbn) {
  try {
    const response = await fetch("https://openlibrary.org/search.json?fields=subject&limit=1&isbn=" + isbn);
    if (response.ok) return (await response.json())?.docs?.[0]?.subject ?? [];
    console.log("The server answered " + response.status);
  } catch (error) {
    // Without Network access this is a ReferenceError: show it.
    if (error instanceof ReferenceError) throw error;
    console.log(error.message);
  }
  return [];
}
