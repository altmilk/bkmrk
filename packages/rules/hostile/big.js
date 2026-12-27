export default (b) => {
  for (let i = 0; i < 100; i++) console.log("L".repeat(163));
  const tags = (p) => Array.from({ length: 100 }, (_, i) => p + i + "x".repeat(95));
  const path = (p) => Array.from({ length: 10 }, (_, j) => p + j + "c".repeat(195));
  return { notes: "n".repeat(99000), title: "t".repeat(1990), addTags: tags("a"), removeTags: tags("r"),
    addCollections: Array.from({ length: 20 }, (_, i) => path("a" + i)), removeCollections: Array.from({ length: 20 }, (_, i) => path("r" + i)) };
};
