<script lang="ts">
  import { appPrice, areaText, authorList, clockText, countsText, discussionCounts, durationText, employmentText, episodeText, eventWhen, handleText, initials, jobClosed, jobPlace, kindLabel, mediaText, paperDate, paperIds, placeKindLabel, questionFact, ratingText, repositoryName, salaryText, secondsMinutes, snippetFact, starsText, statusLabel, stepGroups, totalTime, viewsText, visibilityLabel, type RecipeDetails } from "./details.ts";
  import type { Attachment } from "svelte/attachments";
  import type { BookmarkRow } from "./source.ts";

  interface Props {
    bookmark: BookmarkRow;
    words: number;
    /** Fills an element with `text` as text nodes, never markup, the search's matches in `mark` elements. */
    marked(text: string): Attachment<HTMLElement>;
  }

  let { bookmark, words, marked }: Props = $props();

  const WORDS_PER_MINUTE = 230;
  const number = new Intl.NumberFormat();
  const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

  const details = $derived(bookmark.details);
  const title = $derived(bookmark.title || bookmark.address);
  const length = $derived(words > 0 ? `${number.format(words)} ${words === 1 ? "word" : "words"} · ${Math.max(1, Math.round(words / WORDS_PER_MINUTE))} min read` : undefined);

  function recipeFacts(recipe: RecipeDetails): [value: string, label: string][] {
    const facts: [string, string][] = [];
    if (recipe.prep !== undefined) facts.push([durationText(recipe.prep), "Prep"]);
    if (recipe.cook !== undefined) facts.push([durationText(recipe.cook), "Cook"]);
    const total = totalTime(recipe);
    if (total !== undefined) facts.push([durationText(total), "Total"]);
    if (recipe.yield !== undefined) {
      const serves = /^(\d+)(?:\s+servings?)?$/iu.exec(recipe.yield.trim())?.[1];
      facts.push(serves === undefined ? [recipe.yield, "Makes"] : [serves, "Serves"]);
    }
    return facts;
  }
</script>

{#if details?.type === "post"}
  {@const site = details.site}
  {@const name = details.author.name ?? details.author.handle}
  {@const quoted = details.quoted}
  <header class="post">
    <h1 class="visually-hidden" dir="auto">{title}</h1>
    <div class="author">
      <span class="avatar lg" aria-hidden="true">{initials(name)}</span>
      <p>
        <span class="name" dir="auto">{name}</span>
        <span class="handle"><span dir="auto">{handleText(site, details.author.handle)}</span>{#if details.published !== undefined}{` · ${day.format(details.published)}`}{/if}</span>
      </p>
    </div>
    {#if details.replyTo?.handle !== undefined}<p class="reply">Replying to {handleText(site, details.replyTo.handle)}</p>{/if}
    {#if quoted !== undefined}
      <blockquote>
        {#if quoted.author !== undefined}
          {@const quotedName = quoted.author.name ?? quoted.author.handle}
          <p class="quoted-author">
            {#if quotedName !== undefined}<span class="avatar" aria-hidden="true">{initials(quotedName)}</span>{/if}
            {#if quoted.author.name !== undefined}<span class="name" dir="auto">{quoted.author.name}</span>{/if}
            {#if quoted.author.handle !== undefined}<span dir="auto">{handleText(site, quoted.author.handle)}</span>{/if}
          </p>
        {/if}
        {#if quoted.text !== undefined}<p class="quoted-text" dir="auto" {@attach marked(quoted.truncated ? `${quoted.text}…` : quoted.text)}></p>{/if}
      </blockquote>
    {/if}
    {#if details.text !== undefined}<p class="body" dir="auto" lang={details.lang} {@attach marked(details.truncated ? `${details.text}…` : details.text)}></p>{/if}
    {#if details.media !== undefined}
      {#if details.media.alt !== undefined && details.media.alt.length > 0}
        <ul class="alts">
          {#each details.media.alt as alt, i (i)}<li><strong>Image {i + 1}</strong> <span dir="auto">{alt}</span></li>{/each}
        </ul>
      {:else if mediaText(details.media) !== ""}
        <p class="meta">{mediaText(details.media)}</p>
      {/if}
    {/if}
    {#if details.counts !== undefined && countsText(details.counts) !== ""}<p class="meta">{countsText(details.counts)}</p>{/if}
  </header>
{:else if details?.type === "recipe"}
  {@const facts = recipeFacts(details)}
  <header class="recipe">
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">Recipe{#if details.rating !== undefined}{` · ${ratingText(details.rating)}`}{/if}</p>
    {#if facts.length > 0}
      <dl class="facts">
        {#each facts as [value, label] (label)}<div><dt>{label}</dt><dd dir="auto">{value}</dd></div>{/each}
      </dl>
    {/if}
    {#if details.ingredients !== undefined}
      <h2>Ingredients</h2>
      <ul class="ingredients">
        {#each details.ingredients as line, i (i)}<li dir="auto" {@attach marked(line)}></li>{/each}
      </ul>
    {/if}
    {#if details.steps !== undefined}
      <h2>Steps</h2>
      {#each stepGroups(details) as group (group.start)}
        {#if group.name !== undefined}<h3 dir="auto">{group.name}</h3>{/if}
        <ol class="steps" start={group.start + 1} style:counter-reset="step {group.start}">
          {#each group.steps as step, i (i)}<li dir="auto" {@attach marked(step)}></li>{/each}
        </ol>
      {/each}
    {/if}
  </header>
{:else if details?.type === "video"}
  {@const facts = [details.duration === undefined ? undefined : clockText(details.duration), details.published === undefined ? undefined : day.format(details.published), details.views === undefined ? undefined : viewsText(details.views)].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{details.channel === undefined ? "Video" : "Video · "}{#if details.channel !== undefined}<b dir="auto">{details.channel}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "repository"}
  {@const facts = [details.language, details.stars === undefined ? undefined : starsText(details.stars), details.license, length].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">Repository · <b dir="auto">{repositoryName(details)}</b>{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "snippet"}
  {@const facts = [snippetFact(details), details.visibility === undefined || details.visibility === "public" ? undefined : visibilityLabel(details.visibility), length].filter((part) => part !== undefined && part !== details.owner)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{details.owner === undefined ? "Snippet" : "Snippet · "}{#if details.owner !== undefined}<b dir="auto">{details.owner}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "paper"}
  {@const authors = authorList(details, 10)}
  {@const facts = [details.venue, details.date === undefined ? undefined : paperDate(details.date), paperIds(details), length].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{authors === undefined ? "Paper" : "Paper · "}{#if authors !== undefined}<b dir="auto">{authors}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "question"}
  {@const facts = [details.published === undefined ? undefined : day.format(details.published), questionFact(details), length].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{details.author === undefined ? "Question" : "Question · Asked by "}{#if details.author !== undefined}<b dir="auto">{details.author}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "discussion"}
  {@const facts = [details.published === undefined ? undefined : day.format(details.published), details.forum, discussionCounts(details), length].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{details.author === undefined ? "Discussion" : "Discussion · Posted by "}{#if details.author !== undefined}<b dir="auto">{details.author}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "book" || details?.type === "movie" || details?.type === "podcast" || details?.type === "music"}
  {@const people = details.type === "book" ? details.authors : details.type === "movie" ? details.directors : details.type === "podcast" ? details.hosts : details.artists}
  {@const word = details.type === "movie" ? " · Directed by " : details.type === "podcast" ? " · Hosted by " : " · By "}
  {@const place = details.type === "movie" ? (details.kind === "episode" ? [details.series, episodeText(details.season, details.episode)] : []) : details.type === "podcast" ? [details.show, episodeText(details.season, details.episode)] : details.type === "music" && details.album !== undefined ? [`from ${details.album}`] : []}
  {@const span = details.type === "movie" && details.runtime !== undefined ? durationText({ minutes: details.runtime }) : details.type === "podcast" && details.duration !== undefined ? durationText({ minutes: secondsMinutes(details.duration) }) : details.type === "music" && details.duration !== undefined ? clockText(details.duration) : undefined}
  {@const facts = [...place, details.date === undefined ? undefined : paperDate(details.date), span, length].filter((part) => part !== undefined)}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{kindLabel(details)}{#if people !== undefined && people.length > 0}{word}<b dir="auto">{people.slice(0, 10).join(", ")}</b>{/if}{facts.map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else if details?.type === "event" || details?.type === "place" || details?.type === "app" || details?.type === "job"}
  {@const lead = details.type === "event" ? "Event" : details.type === "place" ? placeKindLabel(details.kind) : details.type === "app" ? (details.kind === "game" ? "Game" : "App") : "Job"}
  {@const name = details.type === "event" ? details.organizer : details.type === "app" ? details.developer : details.type === "job" ? details.organization : undefined}
  {@const word = details.type === "event" ? " · Organized by " : details.type === "app" ? " · By " : " · "}
  {@const facts =
    details.type === "event"
      ? [statusLabel(details.status), eventWhen(details), details.venue, areaText(details)]
      : details.type === "place"
        ? [details.street, areaText(details), details.phone]
        : details.type === "app"
          ? [details.platforms?.slice(0, 3).join(", "), appPrice(details)]
          : [jobClosed(details) ? "Closed" : undefined, jobPlace(details), details.employment === undefined ? undefined : employmentText(details.employment), details.salary === undefined ? undefined : salaryText(details.salary)]}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    <p class="meta">{lead}{#if name !== undefined}{word}<b dir="auto">{name}</b>{/if}{[...facts, length].filter((part) => part !== undefined && part !== "").map((fact) => ` · ${fact}`).join("")}</p>
  </header>
{:else}
  {@const byline = details?.type === "article" ? details.authors?.join(", ") : undefined}
  {@const published = details?.type === "article" && details.published !== undefined ? day.format(details.published) : undefined}
  <header>
    <!-- svelte-ignore a11y_missing_content (`marked` fills the title) -->
    <h1 dir="auto" {@attach marked(title)}></h1>
    {#if byline !== undefined || published !== undefined || length !== undefined}
      <p class="meta">
        {#if byline !== undefined}<b dir="auto">{byline}</b>{/if}{[byline === undefined ? undefined : "", published, length].filter((part) => part !== undefined).join(" · ")}
      </p>
    {/if}
  </header>
{/if}

<style>
  header {
    margin-bottom: 26px;
    font-family: var(--font);
  }

  h1 {
    margin: 0 0 12px;
    font: 650 30px/1.2 var(--read);
    letter-spacing: -0.022em;
    overflow-wrap: anywhere;
  }

  :global(.serif) h1 {
    font-size: 34px;
    font-weight: 500;
    line-height: 1.15;
    letter-spacing: -0.01em;
  }

  p,
  ul,
  ol,
  dl {
    margin: 0;
  }

  .meta {
    color: var(--muted);
    font-size: var(--fs-md);
    line-height: 1.4;
  }

  .meta b {
    color: var(--text);
    font-weight: 600;
  }

  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 22px;
    margin-top: 16px;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .facts div {
    display: flex;
    flex-direction: column-reverse;
  }

  .facts dd {
    margin: 0;
    color: var(--text);
    font-size: 15px;
    font-weight: 600;
  }

  h2 {
    margin: 26px 0 8px;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  h3 {
    margin: 14px 0 6px;
    font-size: var(--fs-md);
    font-weight: 600;
  }

  .ingredients {
    columns: 2;
    column-gap: 32px;
    padding: 0;
    list-style: none;
    font: 400 var(--fs-read) / var(--lh-read) var(--read);
  }

  .ingredients li {
    padding: 4px 0;
    border-bottom: 1px solid var(--line);
    break-inside: avoid;
  }

  .steps {
    padding: 0;
    list-style: none;
    font: 400 var(--fs-read) / var(--lh-read) var(--read);
  }

  .steps li {
    position: relative;
    margin-bottom: 12px;
    padding-left: 34px;
    counter-increment: step;
  }

  .steps li::before {
    content: counter(step);
    position: absolute;
    top: 3px;
    left: 0;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--chip);
    color: var(--chip-text);
    font: 600 12px/22px var(--font);
    text-align: center;
  }

  .author {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
    font-size: var(--fs-md);
    line-height: 1.3;
  }

  .author .name {
    display: block;
    font-weight: 600;
  }

  .handle {
    color: var(--muted);
  }

  .avatar {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--accent-strong);
    color: var(--on-accent);
    font: 600 9.5px/1 var(--font);
  }

  .avatar.lg {
    width: 36px;
    height: 36px;
    font-size: 13px;
  }

  .reply {
    margin-bottom: 8px;
    color: var(--muted);
    font-size: 12.5px;
  }

  blockquote {
    margin: 0 0 14px;
    padding: 11px 13px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
  }

  .quoted-author {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
    color: var(--muted);
    font-size: 12.5px;
  }

  .quoted-author .name {
    color: var(--text);
    font-weight: 600;
  }

  .quoted-text {
    font: 400 15px/1.55 var(--read);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .body {
    margin: 0 0 16px;
    font: 400 20px/1.45 var(--read);
    letter-spacing: -0.012em;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  :global(.serif) .body {
    font-size: 22px;
    line-height: 1.42;
    letter-spacing: 0;
  }

  .alts {
    margin-bottom: 8px;
    padding: 0;
    list-style: none;
    color: var(--text2);
    font-size: var(--fs-sm);
    line-height: 1.45;
  }

  .alts strong {
    color: var(--text);
    font-weight: 600;
  }

  @media (width < 480px) {
    h1 {
      font-size: 26px;
    }
  }
</style>
