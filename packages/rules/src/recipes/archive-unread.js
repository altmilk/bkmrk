// Days after saving that an unread bookmark stays out of the archive.
const DAYS = 30;
// The tag that marks a bookmark as read. Read bookmarks stay where they are.
const READ_TAG = "read";

export default (bookmark) => {
  const age = Date.now() - bookmark.savedAt;
  if (!bookmark.archived && !bookmark.tags.includes(READ_TAG) && age > DAYS * 24 * 60 * 60 * 1000) {
    return { archived: true };
  }
};
