<script lang="ts">
  import type { Snippet } from "svelte";
  import { amountText, answerLabel, answersText, appPrice, areaText, attendanceLabel, authorList, authorNames, authorsLeft, AVAILABILITY_LABELS, clockText, countsText, dayLabel, discussionCounts, durationText, employmentText, episodeText, eventDay, eventViewerTime, eventWhen, handleText, hoursRows, jobClosed, kindLabel, mediaRatingText, placeKindLabel, salaryText, secondsMinutes, initials, mediaText, moneyText, paperDate, paperIds, paperPart, ratingText, repositoryCounts, repositoryName, servings, snippetFileCount, snippetFileFacts, visibilityLabel, statusLabel, stepGroups, ticketText, totalTime, typeLabel, viewsText, votesText, type BookmarkDetails, type QuestionBlock } from "./details.ts";
  import { repeatedClick } from "./clicks.ts";

  interface Props {
    details: BookmarkDetails;
    words: number | undefined;
    actions?: Snippet | undefined;
  }

  let { details, words, actions }: Props = $props();

  const SHOWN = { ingredients: 6, steps: 3 };
  const TEXT_SHOWN = 1200;
  const AUTHORS_SHOWN = 6;
  const WORDS_PER_MINUTE = 230;

  let allIngredients = $state(false);
  let allSteps = $state(false);
  let allText = $state(false);
  let allAuthors = $state(false);
  let allAnswer = $state(false);
  let allQuestion = $state(false);
  let allNames = $state(false);
  let allTracks = $state(false);
  let allPlaces = $state(false);
  let placeLine = $state<HTMLParagraphElement>();
  const PLACES_SHOWN = 3;

  function showPlaces() {
    allPlaces = true;
    queueMicrotask(() => placeLine?.focus());
  }
  let nameLine = $state<HTMLParagraphElement>();
  const NAMES_SHOWN = 6;
  const TRACKS_SHOWN = 6;
  const count = new Intl.NumberFormat();

  function showNames() {
    allNames = true;
    queueMicrotask(() => nameLine?.focus());
  }
  let authorLine = $state<HTMLParagraphElement>();
  let questionText = $state<HTMLDivElement>();

  const QUESTION_LINES = 4;
  const QUESTION_SHOWN = 320;

  function showQuestion() {
    allQuestion = true;
    queueMicrotask(() => questionText?.focus());
  }

  function foldedBlocks(blocks: readonly QuestionBlock[], all: boolean): { blocks: QuestionBlock[]; more: boolean } {
    if (all) return { blocks: [...blocks], more: false };
    const shown: QuestionBlock[] = [];
    let lines = 0;
    let length = 0;
    for (const [i, block] of blocks.entries()) {
      const parts = block.text.split("\n");
      const kept: string[] = [];
      for (const line of parts) {
        const room = QUESTION_SHOWN - length;
        if (lines === QUESTION_LINES || (room < 40 && lines > 0)) break;
        const text = line.length <= room ? line : clipped(line, false, Math.max(room, 40));
        kept.push(text);
        lines++;
        length += text.length;
        if (text !== line) break;
      }
      if (kept.length > 0) shown.push(block.code === true ? { text: kept.join("\n"), code: true } : { text: kept.join("\n") });
      if (kept.length < parts.length || kept.at(-1) !== parts.at(-1)) return { blocks: shown, more: true };
      if (i < blocks.length - 1 && (lines === QUESTION_LINES || QUESTION_SHOWN - length < 40)) return { blocks: shown, more: true };
    }
    return { blocks: shown, more: false };
  }

  function showAuthors() {
    allAuthors = true;
    queueMicrotask(() => authorLine?.focus());
  }

  const longDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

  function clipped(text: string, all: boolean, limit = TEXT_SHOWN): string {
    if (all || text.length <= limit) return text;
    const cut = text.slice(0, limit);
    const space = cut.search(/\s\S*$/u);
    return `${space > limit / 2 ? cut.slice(0, space) : cut}…`;
  }

  function clippedBlocks(blocks: readonly QuestionBlock[], all: boolean): { blocks: QuestionBlock[]; more: boolean } {
    if (all) return { blocks: [...blocks], more: false };
    const shown: QuestionBlock[] = [];
    let length = 0;
    for (const block of blocks) {
      if (length + block.text.length <= TEXT_SHOWN) {
        shown.push(block);
        length += block.text.length;
        continue;
      }
      const room = TEXT_SHOWN - length;
      if (shown.length === 0 || (block.code !== true && room > 200)) shown.push(block.code === true ? block : { text: clipped(block.text, false, Math.max(room, 200)) });
      return { blocks: shown, more: true };
    }
    return { blocks: shown, more: false };
  }

  function once(action: () => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action();
    };
  }
</script>

{#snippet lead(content: Snippet)}
  <div class="lead">
    <div class="lead-content">{@render content()}</div>
    {@render actions?.()}
  </div>
{/snippet}

<section class="details {details.type}" aria-label={typeLabel(details.type)}>
  {#if details.type === "recipe"}
    {@const total = totalTime(details)}
    {#snippet times()}
      {@const parts = [details.prep === undefined ? undefined : `Prep ${durationText(details.prep)}`, details.cook === undefined ? undefined : `Cook ${durationText(details.cook)}`].filter((part) => part !== undefined)}
      {#if parts.length > 0 || total !== undefined}
        <p>{parts.join(" · ")}{#if total !== undefined}{parts.length > 0 ? " · " : ""}<strong>Total {durationText(total)}</strong>{/if}</p>
      {/if}
      {@const facts = [details.yield === undefined ? undefined : servings(details.yield), details.rating === undefined ? undefined : `★ ${ratingText(details.rating)}`].filter((part) => part !== undefined)}
      {#if facts.length > 0}<p dir="auto">{facts.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(times)}
    {#if details.ingredients !== undefined}
      {@const shown = allIngredients ? details.ingredients : details.ingredients.slice(0, SHOWN.ingredients)}
      <div class="part-head">
        <h3>Ingredients</h3>
        {#if !allIngredients && details.ingredients.length > SHOWN.ingredients}
          <button type="button" class="more" onclick={once(() => (allIngredients = true))}>Show all {details.ingredients.length}</button>
        {/if}
      </div>
      <ul class="ingredients">
        {#each shown as line, i (i)}<li dir="auto">{line}</li>{/each}
      </ul>
    {/if}
    {#if details.steps !== undefined}
      {@const limit = allSteps ? Infinity : SHOWN.steps}
      <div class="part-head">
        <h3>Steps</h3>
        {#if !allSteps && details.steps.length > SHOWN.steps}
          <button type="button" class="more" onclick={once(() => (allSteps = true))}>Show all {details.steps.length}</button>
        {/if}
      </div>
      {#each stepGroups(details).filter((group) => group.start < limit) as group (group.start)}
        {#if group.name !== undefined}<h4 dir="auto">{group.name}</h4>{/if}
        <ol class="steps" start={group.start + 1}>
          {#each group.steps.slice(0, Math.max(0, limit - group.start)) as step, i (i)}<li dir="auto">{step}</li>{/each}
        </ol>
      {/each}
    {/if}
  {:else if details.type === "product"}
    {@const availability = details.availability === undefined ? undefined : AVAILABILITY_LABELS[details.availability]}
    {#snippet price()}
      <p class="price-line">
        {#if details.lowPrice !== undefined && details.highPrice !== undefined}
          <span class="price">{amountText(details.lowPrice, details.currency)}–{amountText(details.highPrice, details.currency)}</span>
        {:else if details.price !== undefined}
          <span class="price">{moneyText(details.price, details.currency)}</span>
        {/if}
        {#if availability !== undefined}<span class="availability" class:in-stock={details.availability === "in-stock"}>{availability}</span>{/if}
        {#if details.brand !== undefined}<span class="brand" dir="auto">{details.brand}</span>{/if}
      </p>
    {/snippet}
    {@render lead(price)}
    {#if details.rating !== undefined}<p class="muted">★ {ratingText(details.rating)}</p>{/if}
    {#if details.priceReadAt !== undefined}
      <p class="muted">
        Price read {dayLabel(details.priceReadAt)}{#if details.previousPrice !== undefined}, was {moneyText(details.previousPrice, details.previousPrice.currency)} on {dayLabel(details.previousPrice.readAt)}{/if}
      </p>
    {/if}
  {:else if details.type === "post"}
    {@const site = details.site}
    {@const name = details.author.name ?? details.author.handle}
    {#snippet author()}
      <div class="author">
        <span class="avatar" aria-hidden="true">{initials(name)}</span>
        <p class="who">
          {#if details.author.name !== undefined}<span class="name" dir="auto">{details.author.name}</span>{/if}
          <span class="handle" dir="auto">{handleText(site, details.author.handle)}</span>
        </p>
      </div>
    {/snippet}
    {@render lead(author)}
    {#if details.replyTo?.handle !== undefined}<p class="muted">Replying to {handleText(site, details.replyTo.handle)}</p>{/if}
    {#if details.text !== undefined}
      <p class="body" dir="auto" lang={details.lang}>{clipped(details.text, allText)}{#if details.truncated && (allText || details.text.length <= TEXT_SHOWN)}…{/if}</p>
      {#if !allText && details.text.length > TEXT_SHOWN}<button type="button" class="more" onclick={once(() => (allText = true))}>Show all</button>{/if}
    {/if}
    {#if details.truncated}<p class="muted">Text cut off on the page</p>{/if}
    {#if details.quoted !== undefined}
      {@const quoted = details.quoted}
      <blockquote>
        {#if quoted.author !== undefined}
          <p class="who">
            {#if quoted.author.name !== undefined}<span class="name" dir="auto">{quoted.author.name}</span>{/if}
            {#if quoted.author.handle !== undefined}<span class="handle" dir="auto">{handleText(site, quoted.author.handle)}</span>{/if}
          </p>
        {/if}
        {#if quoted.text !== undefined}<p class="quoted-text" dir="auto">{clipped(quoted.text, false)}{#if quoted.truncated}…{/if}</p>{/if}
      </blockquote>
    {/if}
    {#if details.media !== undefined}
      {#if details.media.alt !== undefined && details.media.alt.length > 0}
        <ul class="alts">
          {#each details.media.alt as alt, i (i)}<li><strong>Image {i + 1}</strong> <span dir="auto">{alt}</span></li>{/each}
        </ul>
      {:else if mediaText(details.media) !== ""}
        <p class="muted">{mediaText(details.media)}</p>
      {/if}
    {/if}
    {@const counts = details.counts === undefined ? "" : countsText(details.counts)}
    {#if details.published !== undefined || counts !== ""}
      <p class="muted">{[details.published === undefined ? undefined : `Posted ${dayLabel(details.published)}`, counts].filter((part) => part !== undefined && part !== "").join(" · ")}</p>
    {/if}
  {:else if details.type === "video"}
    {@const byline = [details.channel, details.duration === undefined ? undefined : clockText(details.duration), details.published === undefined ? undefined : longDay.format(details.published)].filter((part) => part !== undefined)}
    {#snippet line()}
      {#if byline.length > 0}<p class="byline" dir="auto">{byline.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.views !== undefined}<p class="muted">{viewsText(details.views)}{#if details.viewsReadAt !== undefined}{` · read ${dayLabel(details.viewsReadAt)}`}{/if}</p>{/if}
    {#if details.description !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.description, false)}</p>{/if}
  {:else if details.type === "repository"}
    {@const byline = [details.language, details.license].filter((part) => part !== undefined)}
    {@const counts = repositoryCounts(details)}
    {@const flags = [details.archived ? "Archived" : undefined, details.fork ? "Fork" : undefined, details.defaultBranch === undefined ? undefined : `Default branch ${details.defaultBranch}`].filter((part) => part !== undefined)}
    {#snippet line()}
      <p class="byline" dir="auto"><strong>{repositoryName(details)}</strong>{byline.map((part) => ` · ${part}`).join("")}</p>
    {/snippet}
    {@render lead(line)}
    {#if details.description !== undefined}<p class="description" dir="auto">{details.description}</p>{/if}
    {#if details.topics !== undefined && details.topics.length > 0}<p class="topics" dir="auto">{details.topics.join(" · ")}</p>{/if}
    {#if counts !== ""}<p class="muted">{counts}{#if details.countsReadAt !== undefined}{` · read ${dayLabel(details.countsReadAt)}`}{/if}</p>{/if}
    {#if flags.length > 0}<p class="muted" dir="auto">{flags.join(" · ")}</p>{/if}
  {:else if details.type === "snippet"}
    {@const byline = [details.owner, details.visibility === undefined ? undefined : visibilityLabel(details.visibility), details.updated !== undefined ? `Updated ${longDay.format(details.updated)}` : details.created === undefined ? undefined : `Created ${longDay.format(details.created)}`].filter((part) => part !== undefined)}
    {@const counts = repositoryCounts(details)}
    {@const files = snippetFileCount(details)}
    {#snippet line()}
      {#if byline.length > 0}<p class="byline" dir="auto">{byline.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.description !== undefined}<p class="description" dir="auto">{details.description}</p>{/if}
    {#if details.files !== undefined}
      <ul class="files" aria-label={files === 1 ? "1 file" : `${files} files`}>
        {#each details.files as file, i (i)}
          {@const facts = snippetFileFacts(file)}
          <li><span class="file-name" dir="auto">{file.name}</span>{#if facts !== ""}<span class="muted">{` ${facts}`}</span>{/if}</li>
        {/each}
      </ul>
      {#if details.moreFiles !== undefined}<p class="muted">and {details.moreFiles} more {details.moreFiles === 1 ? "file" : "files"}</p>{/if}
    {/if}
    {#if counts !== ""}<p class="muted">{counts}{#if details.countsReadAt !== undefined}{` · read ${dayLabel(details.countsReadAt)}`}{/if}</p>{/if}
  {:else if details.type === "paper"}
    {@const authors = authorList(details)}
    {@const folded = !allAuthors && (details.authors?.length ?? 0) > AUTHORS_SHOWN}
    {@const published = [details.venue, paperPart(details), details.date === undefined ? undefined : paperDate(details.date)].filter((part) => part !== undefined)}
    {@const ids = paperIds(details)}
    {#snippet line()}
      {#if authors !== undefined}
        <p class="byline authors" dir="auto" tabindex="-1" bind:this={authorLine}>
          {#if folded}{authorNames(details, AUTHORS_SHOWN)}, <button type="button" class="more inline" onclick={once(showAuthors)}>and {authorsLeft(details, AUTHORS_SHOWN)} more</button>{:else}{authors}{/if}
        </p>
      {/if}
      {#if published.length > 0}<p class="venue" dir="auto">{published.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if ids !== undefined}<p class="muted ids">{ids}</p>{/if}
    {#if details.abstract !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.abstract, false)}</p>{/if}
  {:else if details.type === "question"}
    {@const byline = [details.author === undefined ? undefined : `Asked by ${details.author}`, details.published === undefined ? undefined : longDay.format(details.published)].filter((part) => part !== undefined)}
    {@const counts = [details.answers === undefined ? undefined : answersText(details.answers), details.score === undefined ? undefined : votesText(details.score)].filter((part) => part !== undefined)}
    {#snippet line()}
      {#if byline.length > 0}<p class="byline" dir="auto">{byline.join(" · ")}</p>{/if}
      {#if details.tags !== undefined && details.tags.length > 0}<p class="topics" dir="auto">{details.tags.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if counts.length > 0}<p class="muted">{counts.join(" · ")}{#if details.countsReadAt !== undefined}{` · read ${dayLabel(details.countsReadAt)}`}{/if}</p>{/if}
    {#if details.body !== undefined}
      {@const question = foldedBlocks(details.body, allQuestion)}
      <div class="part-head">
        <h3>Question</h3>
        {#if question.more}<button type="button" class="more" onclick={once(showQuestion)}>Show all</button>{/if}
      </div>
      <div class="blocks" role="group" aria-label="Question text" tabindex="-1" bind:this={questionText}>
        {#each question.blocks as block, i (i)}{#if block.code}<pre class="code">{block.text}</pre>{:else}<p class="description lines" dir="auto">{block.text}</p>{/if}{/each}
      </div>
      {#if details.truncated && !question.more}<p class="muted">Question cut off</p>{/if}
    {/if}
    {#if details.answer !== undefined}
      {@const answer = details.answer}
      {@const shown = clippedBlocks(answer.body ?? [], allAnswer)}
      {@const facts = [answer.author, answer.published === undefined ? undefined : longDay.format(answer.published), answer.score === undefined ? undefined : votesText(answer.score)].filter((part) => part !== undefined)}
      <div class="part-head">
        <h3>{answerLabel(answer)}</h3>
        {#if shown.more}<button type="button" class="more" onclick={once(() => (allAnswer = true))}>Show all</button>{/if}
      </div>
      {#if facts.length > 0}<p class="muted" dir="auto">{facts.join(" · ")}</p>{/if}
      <div class="blocks">
        {#each shown.blocks as block, i (i)}{#if block.code}<pre class="code">{block.text}</pre>{:else}<p class="answer-text" dir="auto">{block.text}</p>{/if}{/each}
      </div>
      {#if answer.truncated && !shown.more}<p class="muted">Answer cut off</p>{/if}
    {/if}
  {:else if details.type === "discussion"}
    {@const byline = [details.author === undefined ? undefined : `Posted by ${details.author}`, details.published === undefined ? undefined : longDay.format(details.published)].filter((part) => part !== undefined)}
    {@const where = [details.forum, ...(details.tags ?? [])].filter((part) => part !== undefined)}
    {@const counts = discussionCounts(details)}
    {#snippet line()}
      {#if byline.length > 0}<p class="byline" dir="auto">{byline.join(" · ")}</p>{/if}
      {#if where.length > 0}<p class="topics" dir="auto">{where.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.linkHost !== undefined}<p class="muted" dir="auto">Links to {details.linkHost}</p>{/if}
    {#if counts !== undefined}<p class="muted">{counts}{#if details.countsReadAt !== undefined}{` · read ${dayLabel(details.countsReadAt)}`}{/if}</p>{/if}
    {#if details.body !== undefined}
      {@const opening = foldedBlocks(details.body, allQuestion)}
      <div class="part-head">
        <h3>Opening post</h3>
        {#if opening.more}<button type="button" class="more" onclick={once(showQuestion)}>Show all</button>{/if}
      </div>
      <div class="blocks" role="group" aria-label="Opening post text" tabindex="-1" bind:this={questionText}>
        {#each opening.blocks as block, i (i)}{#if block.code}<pre class="code">{block.text}</pre>{:else}<p class="description lines" dir="auto">{block.text}</p>{/if}{/each}
      </div>
      {#if details.truncated && !opening.more}<p class="muted">Opening post cut off</p>{/if}
    {/if}
  {:else if details.type === "book" || details.type === "movie" || details.type === "podcast" || details.type === "music"}
    {@const people = details.type === "book" ? details.authors : details.type === "movie" ? details.cast : undefined}
    {@const folded = people !== undefined && !allNames && people.length > NAMES_SHOWN}
    {@const year = details.date === undefined ? undefined : paperDate(details.date)}
    {@const by = details.type === "movie" ? details.directors : details.type === "podcast" ? details.hosts : details.type === "music" ? details.artists : undefined}
    {@const byWord = details.type === "movie" ? "Directed by" : details.type === "podcast" ? "Hosted by" : "By"}
    {@const part =
      details.type === "movie" ? (details.kind === "episode" ? [details.series, episodeText(details.season, details.episode)] : []) : details.type === "podcast" ? [details.show, episodeText(details.season, details.episode)] : details.type === "music" && details.album !== undefined ? [`From ${details.album}`] : []}
    {@const shownPart = part.filter((piece) => piece !== undefined)}
    {@const facts =
      details.type === "book"
        ? [details.publisher, details.format, details.edition, year]
        : details.type === "movie"
          ? [year, details.runtime === undefined ? undefined : durationText({ minutes: details.runtime }), details.contentRating]
          : details.type === "podcast"
            ? [year, details.duration === undefined ? undefined : durationText({ minutes: secondsMinutes(details.duration) })]
            : [details.label, year, details.duration === undefined ? undefined : clockText(details.duration), details.trackCount === undefined ? undefined : `${count.format(details.trackCount)} ${details.trackCount === 1 ? "track" : "tracks"}`]}
    {@const shownFacts = facts.filter((fact) => fact !== undefined)}
    {#snippet line()}
      <p class="kind">{kindLabel(details)}</p>
      {#if shownPart.length > 0}<p class="byline" dir="auto"><strong>{shownPart[0]}</strong>{shownPart.slice(1).map((piece) => ` · ${piece}`).join("")}</p>{/if}
      {#if details.type === "book" && people !== undefined && people.length > 0}
        <p class="byline authors" dir="auto" tabindex="-1" bind:this={nameLine}>
          {#if folded}By {people.slice(0, NAMES_SHOWN).join(", ")}, <button type="button" class="more inline" onclick={once(showNames)}>and {count.format(people.length - NAMES_SHOWN)} more</button>{:else}By {people.join(", ")}{/if}
        </p>
      {:else if by !== undefined && by.length > 0}
        <p class="byline" dir="auto">{byWord} {by.join(", ")}</p>
      {/if}
      {#if shownFacts.length > 0}<p class="venue" dir="auto">{shownFacts.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.type === "movie" && people !== undefined && people.length > 0}
      <p class="topics authors" dir="auto" tabindex="-1" bind:this={nameLine}>
        {#if folded}With {people.slice(0, NAMES_SHOWN).join(", ")}, <button type="button" class="more inline" onclick={once(showNames)}>and {count.format(people.length - NAMES_SHOWN)} more</button>{:else}With {people.join(", ")}{/if}
      </p>
    {/if}
    {#if details.type === "book" && details.series !== undefined}<p class="topics" dir="auto">{details.series}{details.position === undefined ? "" : `, #${details.position}`}</p>{/if}
    {#if (details.type === "book" || details.type === "movie" || details.type === "music") && details.genres !== undefined && details.genres.length > 0}<p class="topics" dir="auto">{details.genres.join(" · ")}</p>{/if}
    {#if details.type === "book"}
      {@const ids = [details.pages === undefined ? undefined : `${count.format(details.pages)} pages`, details.isbn === undefined ? undefined : `ISBN ${details.isbn}`].filter((part) => part !== undefined)}
      {#if ids.length > 0}<p class="muted ids">{ids.join(" · ")}</p>{/if}
    {/if}
    {#if (details.type === "book" || details.type === "movie") && details.rating !== undefined}<p class="muted">★ {mediaRatingText(details.rating)}{#if details.ratingReadAt !== undefined}{` · read ${dayLabel(details.ratingReadAt)}`}{/if}</p>{/if}
    {#if details.type === "music" && details.tracks !== undefined && details.tracks.length > 0}
      {@const total = details.trackCount ?? details.tracks.length}
      <div class="part-head">
        <h3>Tracks</h3>
        {#if !allTracks && details.tracks.length > TRACKS_SHOWN}
          <button type="button" class="more" onclick={once(() => (allTracks = true))}>Show all {count.format(details.tracks.length)}</button>
        {/if}
      </div>
      <ol class="tracks">
        {#each allTracks ? details.tracks : details.tracks.slice(0, TRACKS_SHOWN) as track, i (i)}<li dir="auto">{track}</li>{/each}
      </ol>
      {#if allTracks && total > details.tracks.length}<p class="muted">{count.format(total - details.tracks.length)} more not saved</p>{/if}
    {/if}
    {#if details.type !== "music" && details.description !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.description, false)}</p>{/if}
  {:else if details.type === "event"}
    {@const status = statusLabel(details.status)}
    {@const viewer = eventViewerTime(details)}
    {@const where = [details.venue, areaText(details)].filter((part) => part !== undefined)}
    {@const people = details.performers ?? []}
    {@const folded = !allNames && people.length > NAMES_SHOWN}
    {#snippet line()}
      <p class="kind">{status === undefined ? "Event" : "Event · "}{#if status !== undefined}<span class="status">{status}</span>{/if}</p>
      <p class="byline" dir="auto"><strong>{eventWhen(details)}</strong></p>
      {#if viewer !== undefined}<p class="muted">Your time: {viewer}</p>{/if}
      {#if where.length > 0 || details.attendance !== undefined}<p class="venue" dir="auto">{[...where, details.attendance === undefined ? undefined : attendanceLabel(details.attendance)].filter((part) => part !== undefined).join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.organizer !== undefined}<p class="byline" dir="auto">Organized by {details.organizer}</p>{/if}
    {#if people.length > 0}
      <p class="topics authors" dir="auto" tabindex="-1" bind:this={nameLine}>
        {#if folded}With {people.slice(0, NAMES_SHOWN).join(", ")}, <button type="button" class="more inline" onclick={once(showNames)}>and {count.format(people.length - NAMES_SHOWN)} more</button>{:else}With {people.join(", ")}{/if}
      </p>
    {/if}
    {#if details.price !== undefined}<p class="muted">Tickets {ticketText(details.price)}{#if details.priceReadAt !== undefined}{` · read ${dayLabel(details.priceReadAt)}`}{/if}</p>{/if}
    {#if details.description !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.description, false)}</p>{/if}
  {:else if details.type === "place"}
    {@const area = [details.locality, [details.region, details.postalCode].filter((part) => part !== undefined).join(" ") || undefined, details.country].filter((part) => part !== undefined)}
    {@const more = [details.cuisines?.join(", "), details.priceRange].filter((part) => part !== undefined && part !== "")}
    {#snippet line()}
      <p class="kind">{placeKindLabel(details.kind)}</p>
      {#if details.street !== undefined}<p class="byline" dir="auto">{details.street}</p>{/if}
      {#if area.length > 0}<p class="byline" dir="auto">{area.join(", ")}</p>{/if}
      {#if details.phone !== undefined}<p class="venue" dir="auto">{details.phone}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if more.length > 0}<p class="topics" dir="auto">{more.join(" · ")}</p>{/if}
    {#if details.rating !== undefined}<p class="muted">★ {mediaRatingText(details.rating)}{#if details.ratingReadAt !== undefined}{` · read ${dayLabel(details.ratingReadAt)}`}{/if}</p>{/if}
    {#if details.hours !== undefined && details.hours.length > 0}
      <div class="part-head"><h3>Hours</h3></div>
      <table class="hours">
        <tbody>
          {#each hoursRows(details.hours) as row (row.days)}<tr><th scope="row">{row.days}</th><td>{row.hours}</td></tr>{/each}
        </tbody>
      </table>
    {/if}
  {:else if details.type === "app"}
    {@const facts = [appPrice(details), details.version === undefined ? undefined : `Version ${details.version}`, details.released === undefined ? undefined : paperDate(details.released), details.contentRating].filter((part) => part !== undefined)}
    {#snippet line()}
      <p class="kind">{details.kind === "game" ? "Game" : "App"}{#if details.category !== undefined && details.category !== "Game"}{` · ${details.category}`}{/if}</p>
      {#if details.developer !== undefined}<p class="byline" dir="auto">By {details.developer}{#if details.publisher !== undefined}{` · Published by ${details.publisher}`}{/if}</p>{:else if details.publisher !== undefined}<p class="byline" dir="auto">Published by {details.publisher}</p>{/if}
      {#if facts.length > 0}<p class="venue" dir="auto">{facts.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.platforms !== undefined && details.platforms.length > 0}<p class="topics" dir="auto">{details.platforms.join(" · ")}</p>{/if}
    {#if details.genres !== undefined && details.genres.length > 0}<p class="topics" dir="auto">{details.genres.join(" · ")}</p>{/if}
    {#if details.rating !== undefined}<p class="muted">★ {mediaRatingText(details.rating)}{#if details.ratingReadAt !== undefined}{` · read ${dayLabel(details.ratingReadAt)}`}{/if}</p>{/if}
    {#if details.priceReadAt !== undefined}<p class="muted">Price read {dayLabel(details.priceReadAt)}</p>{/if}
    {#if details.description !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.description, false)}</p>{/if}
  {:else if details.type === "job"}
    {@const places = (details.locations ?? []).map(areaText).filter((place) => place !== undefined)}
    {@const foldedPlaces = !allPlaces && places.length > PLACES_SHOWN}
    {@const pay = details.salary === undefined ? undefined : salaryText(details.salary)}
    {@const dates = [details.posted === undefined ? undefined : `Posted ${paperDate(details.posted)}`, details.validThrough === undefined ? undefined : `${jobClosed(details) ? "Closed" : "Closes"} ${eventDay(details.validThrough)}`].filter((part) => part !== undefined)}
    {#snippet line()}
      <p class="kind">{jobClosed(details) ? "Job · " : "Job"}{#if jobClosed(details)}<span class="status">Closed</span>{/if}</p>
      {#if details.organization !== undefined}<p class="byline" dir="auto"><strong>{details.organization}</strong></p>{/if}
      {#if details.employment !== undefined && details.employment.length > 0}<p class="venue">{employmentText(details.employment)}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.remote === true}<p class="topics" dir="auto">Remote{#if details.remoteAreas !== undefined && details.remoteAreas.length > 0}{` · ${details.remoteAreas.join(", ")}`}{/if}</p>{/if}
    {#if places.length > 0}
      <p class="topics authors" dir="auto" tabindex="-1" bind:this={placeLine}>
        {#if foldedPlaces}{places.slice(0, PLACES_SHOWN).join(" · ")}, <button type="button" class="more inline" onclick={once(showPlaces)}>and {count.format(places.length - PLACES_SHOWN)} more</button>{:else}{places.join(" · ")}{/if}
      </p>
    {/if}
    {#if pay !== undefined}<p class="muted">{pay}{#if details.salaryReadAt !== undefined}{` · read ${dayLabel(details.salaryReadAt)}`}{/if}</p>{/if}
    {#if dates.length > 0}<p class="muted">{dates.join(" · ")}</p>{/if}
    {#if details.description !== undefined && words === 0}<p class="description lines" dir="auto">{clipped(details.description, false)}</p>{/if}
  {:else}
    {@const read = details.wordCount ?? (words !== undefined && words > 0 ? words : undefined)}
    {@const byline = [details.authors?.join(", "), details.publisher, details.published === undefined ? undefined : longDay.format(details.published), read === undefined ? undefined : `${Math.max(1, Math.round(read / WORDS_PER_MINUTE))} min read`].filter((part) => part !== undefined)}
    {#snippet line()}
      {#if byline.length > 0}<p class="byline" dir="auto">{byline.join(" · ")}</p>{/if}
    {/snippet}
    {@render lead(line)}
    {#if details.description !== undefined && words === 0}<p class="description" dir="auto">{clipped(details.description, false)}</p>{/if}
  {/if}
</section>

<style>
  .details {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .lead {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s2);
    min-height: var(--ctl-h-sm);
  }

  .lead-content {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    padding-top: 3px;
  }

  .lead > :global(.btn.quiet) {
    flex: none;
    margin-right: -8px;
  }

  p,
  ul,
  ol {
    margin: 0;
  }

  .recipe .lead-content p {
    display: flex;
    flex-wrap: wrap;
    gap: 0 12px;
    color: var(--text2);
  }

  .recipe .lead-content strong {
    color: var(--text);
    font-weight: 650;
  }

  .part-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s2);
    margin-top: var(--s3);
  }

  h3,
  h4 {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  h4 {
    margin-top: var(--s2);
    color: var(--text);
    font-size: var(--fs-sm);
  }

  .ingredients {
    columns: 2 170px;
    column-gap: 16px;
    padding: 0;
    list-style: none;
  }

  .ingredients li {
    break-inside: avoid;
    padding-bottom: 4px;
  }

  .status {
    color: var(--danger);
  }

  .hours {
    border-collapse: collapse;
    color: var(--text2);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .hours th {
    padding: 1px 16px 1px 0;
    color: var(--muted);
    font-weight: 500;
    text-align: start;
    vertical-align: top;
    white-space: nowrap;
  }

  .hours td {
    padding: 1px 0;
  }

  .kind {
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .tracks {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 1.75rem;
    color: var(--text2);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .steps {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-left: 1.25rem;
  }

  .price-line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 14px;
  }

  .price {
    font-size: var(--fs-xl);
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .availability {
    color: var(--text2);
    font-weight: 550;
  }

  .availability.in-stock {
    color: var(--add-text);
  }

  .brand {
    color: var(--text2);
  }

  .author {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .avatar {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--accent-strong);
    color: var(--on-accent);
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  blockquote .who {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 0 6px;
  }

  .name {
    font-weight: 600;
  }

  .handle {
    color: var(--muted);
  }

  .body {
    font-size: 15px;
    line-height: 1.55;
    white-space: pre-line;
  }

  blockquote {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 4px 0;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
  }

  .quoted-text {
    white-space: pre-line;
  }

  .alts {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0;
    list-style: none;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .alts strong {
    color: var(--text);
    font-weight: 600;
  }

  .byline {
    color: var(--text2);
  }

  .muted,
  .description {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .files {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .files li {
    display: flex;
    flex-wrap: wrap;
    gap: 0 8px;
    align-items: baseline;
    min-width: 0;
  }

  .file-name {
    min-width: 0;
    overflow-wrap: anywhere;
    font-family: var(--mono);
    font-size: var(--fs-sm);
  }

  .topics,
  .venue {
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .description.lines,
  .answer-text {
    white-space: pre-line;
  }

  .blocks {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .code {
    max-width: 100%;
    margin: 0;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    background: var(--sunk);
    font-family: var(--mono);
    font-size: var(--fs-xs);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .more {
    align-self: flex-start;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-sm);
    font-weight: 550;
    cursor: pointer;
  }

  .more.inline {
    display: inline;
    font-size: inherit;
  }

  .authors:focus {
    outline: none;
  }

  .more:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

</style>
