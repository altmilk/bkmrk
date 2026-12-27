<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { rowDate, rowDateTitle } from "./dates.ts";
  import { amountText, answerLabel, appPrice, areaText, authorList, blocksText, clockText, dayLabel, discussionCounts, durationText, employmentText, episodeText, eventWhen, handleText, initials, jobClosed, jobPlace, kindLabel, moneyText, placeKindLabel, questionFact, ratingValue, repositoryName, salaryText, scaleRating, secondsMinutes, servings, snippetFact, starsText, statusLabel, ticketText, totalTime, workYear } from "./details.ts";
  import Icon from "./Icon.svelte";
  import type { ImageUrls } from "./images.ts";
  import { linkIcon, linkLabel, linkMarked } from "./links.ts";
  import SiteIcon from "./SiteIcon.svelte";
  import type { BookmarkRow } from "./source.ts";

  interface Props {
    row: BookmarkRow;
    site: string;
    urls: ImageUrls | undefined;
    measure: Attachment<HTMLElement>;
    verbs: Snippet<[BookmarkRow]>;
    textStart?: ((id: string) => Promise<string>) | undefined;
  }

  let { row, site, urls, measure, verbs, textStart }: Props = $props();

  const INGREDIENTS = 3;
  const TRACKS = 3;
  const count = new Intl.NumberFormat();
  const AUTHORS = 3;
  const WORDS_PER_MINUTE = 230;
  const BLURB = 600;

  const details = $derived(row.details);
  const CODE_LINES = 5;
  // Sized from the first file's line count, so the lines arriving never change the card's height.
  const codeLines = $derived(details?.type === "snippet" ? Math.max(1, Math.min(CODE_LINES, details.files?.[0]?.lines ?? CODE_LINES)) : 0);
  let firstLines = $state<string | undefined>(undefined);
  $effect(() => {
    const id = row.id;
    const first = details?.type === "snippet" ? details.files?.[0]?.name : undefined;
    const lines = codeLines;
    firstLines = undefined;
    if (lines === 0 || textStart === undefined) return;
    let live = true;
    textStart(id).then(
      (text) => {
        // The page text starts with the first file's name on a line, then a blank line, then its code.
        const body = first !== undefined && text.startsWith(`${first}\n`) ? text.slice(first.length + 1).replace(/^\n/, "") : text;
        if (live) firstLines = body.split("\n").slice(0, lines).join("\n");
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  });
  const title = $derived(row.title || row.address);
  const picture = $derived(details?.type === "post" ? undefined : urls?.thumbnail);
</script>

<div class="main" {@attach measure}>
  {#if picture !== undefined}
    <div class="thumb"><img src={picture} alt="" draggable="false" /></div>
  {/if}
  {#if details?.type === "post"}
    {@const name = details.author.name ?? details.author.handle}
    <a class="title words" href={row.address} tabindex="-1" draggable="false" dir="auto" lang={details.lang}>{details.text ?? title}</a>
    <span class="by">
      <span class="avatar" aria-hidden="true">{initials(name)}</span>
      <span class="who">
        {#if details.author.name !== undefined}<span class="name" dir="auto">{details.author.name}</span>{/if}
        <span class="handle" dir="auto">{handleText(details.site, details.author.handle)}</span>
      </span>
    </span>
  {:else}
    {#if details?.type === "product" && details.brand !== undefined}<span class="brand" dir="auto">{details.brand}</span>{/if}
    {#if details?.type === "repository"}<span class="brand" dir="auto">{repositoryName(details)}</span>{/if}
    {#if details?.type === "movie" && details.kind === "episode" && details.series !== undefined}<span class="brand" dir="auto">{details.series}</span>{/if}
    {#if details?.type === "podcast" && details.show !== undefined}<span class="brand" dir="auto">{details.show}</span>{/if}
    {#if details?.type === "app" && details.developer !== undefined}<span class="brand" dir="auto">{details.developer}</span>{/if}
    {#if details?.type === "job" && details.organization !== undefined}<span class="brand" dir="auto">{details.organization}</span>{/if}
    <a class="title" href={row.address} tabindex="-1" draggable="false" dir="auto">{title}</a>
    {#if details?.type === "recipe"}
      {@const total = totalTime(details)}
      {@const facts = [total === undefined ? undefined : durationText(total), details.yield === undefined ? undefined : servings(details.yield), details.rating === undefined ? undefined : `★ ${ratingValue(details.rating)}`].filter((fact) => fact !== undefined)}
      {#if facts.length > 0}<span class="facts" dir="auto">{facts.join(" · ")}</span>{/if}
      {#if details.ingredients !== undefined && details.ingredients.length > 0}
        <ul class="lines">
          {#each details.ingredients.slice(0, INGREDIENTS) as line, i (i)}<li dir="auto">{line}</li>{/each}
          {#if details.ingredients.length > INGREDIENTS}<li class="more-lines">{details.ingredients.length - INGREDIENTS} more</li>{/if}
        </ul>
      {/if}
    {:else if details?.type === "product"}
      {@const was = details.price !== undefined && details.previousPrice !== undefined && details.previousPrice.currency === details.currency && details.previousPrice.amount > details.price.amount ? details.previousPrice : undefined}
      {#if details.lowPrice !== undefined && details.highPrice !== undefined}
        <span class="price-line"><span class="price">{amountText(details.lowPrice, details.currency)}–{amountText(details.highPrice, details.currency)}</span></span>
      {:else if details.price !== undefined}
        <span class="price-line">
          <span class="price">{moneyText(details.price, details.currency)}</span>
          {#if was !== undefined}<s class="was"><span class="visually-hidden">was</span> {moneyText(was, was.currency)}</s>{/if}
        </span>
      {/if}
    {:else if details?.type === "video"}
      {@const facts = [details.channel, details.duration === undefined ? undefined : clockText(details.duration), details.published === undefined ? undefined : dayLabel(details.published)].filter((fact) => fact !== undefined)}
      {#if facts.length > 0}<span class="facts" dir="auto">{facts.join(" · ")}</span>{/if}
      {#if details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
    {:else if details?.type === "repository"}
      {@const facts = [details.language, details.stars === undefined ? undefined : starsText(details.stars), details.license].filter((fact) => fact !== undefined)}
      {#if facts.length > 0}<span class="facts" dir="auto">{facts.join(" · ")}</span>{/if}
      {#if details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
      {#if details.topics !== undefined && details.topics.length > 0}<span class="topics" dir="auto">{details.topics.join(" · ")}</span>{/if}
    {:else if details?.type === "snippet"}
      {@const facts = [details.owner, snippetFact(details)].filter((fact) => fact !== undefined)}
      {@const names = (details.files ?? []).map((file) => file.name)}
      {#if facts.length > 0}<span class="facts" dir="auto">{[...new Set(facts)].join(" · ")}</span>{/if}
      {#if details.description !== undefined && details.description !== title}<span class="blurb" dir="auto">{details.description}</span>{/if}
      {#if names.length > 1}<span class="topics files" dir="auto">{names.join(" · ")}</span>{/if}
      <pre class="code-lines" dir="ltr" style:--code-lines={codeLines}>{firstLines ?? ""}</pre>
    {:else if details?.type === "paper"}
      {@const authors = authorList(details, AUTHORS)}
      {@const published = [details.venue, details.date?.slice(0, 4)].filter((part) => part !== undefined)}
      {#if authors !== undefined}<span class="facts" dir="auto">{authors}</span>{/if}
      {#if published.length > 0}<span class="topics venue" dir="auto">{published.join(" · ")}</span>{/if}
      {#if details.abstract !== undefined}<span class="blurb" dir="auto">{details.abstract}</span>{/if}
    {:else if details?.type === "question"}
      {@const fact = questionFact(details)}
      {#if fact !== undefined}<span class="facts" dir="auto">{fact}</span>{/if}
      {#if details.body !== undefined}<span class="blurb" dir="auto">{blocksText(details.body).slice(0, BLURB)}</span>{/if}
      {#if details.answer !== undefined}
        <span class="answer-label">{answerLabel(details.answer)}</span>
        <span class="blurb" dir="auto">{blocksText(details.answer.body).slice(0, BLURB)}</span>
      {/if}
    {:else if details?.type === "discussion"}
      {@const counts = discussionCounts(details)}
      {@const where = [details.forum, details.linkHost].filter((part) => part !== undefined)}
      {#if counts !== undefined}<span class="facts" dir="auto">{counts}</span>{/if}
      {#if where.length > 0}<span class="topics venue" dir="auto">{where.join(" · ")}</span>{/if}
      {#if details.body !== undefined}<span class="blurb" dir="auto">{blocksText(details.body).slice(0, BLURB)}</span>{/if}
    {:else if details?.type === "book" || details?.type === "movie" || details?.type === "podcast" || details?.type === "music"}
      {@const people = details.type === "book" ? details.authors : details.type === "movie" ? details.directors : details.type === "podcast" ? details.hosts : details.artists}
      {@const named = people === undefined || people.length === 0 ? undefined : people.length > AUTHORS ? `${people.slice(0, AUTHORS).join(", ")}, and ${count.format(people.length - AUTHORS)} more` : people.join(", ")}
      {@const facts =
        details.type === "movie"
          ? [details.kind === "episode" ? episodeText(details.season, details.episode) : workYear(details.date), details.runtime === undefined ? undefined : durationText({ minutes: details.runtime })]
          : details.type === "podcast"
            ? [episodeText(details.season, details.episode), details.date === undefined ? undefined : workYear(details.date), details.duration === undefined ? undefined : durationText({ minutes: secondsMinutes(details.duration) })]
            : details.type === "music"
              ? [workYear(details.date), details.kind === "track" ? (details.duration === undefined ? undefined : clockText(details.duration)) : details.trackCount === undefined ? undefined : `${count.format(details.trackCount)} ${details.trackCount === 1 ? "track" : "tracks"}`]
              : [workYear(details.date), details.format]}
      {@const shownFacts = [kindLabel(details), ...facts.filter((fact) => fact !== undefined)]}
      {#if named !== undefined}<span class="facts" dir="auto">{named}</span>{/if}
      <span class="topics venue" dir="auto">{shownFacts.join(" · ")}{#if (details.type === "book" || details.type === "movie") && details.rating !== undefined}{` · ★ ${ratingValue(details.rating)} of ${count.format(details.rating.best)}`}{/if}</span>
      {#if details.type === "music" && details.tracks !== undefined && details.tracks.length > 0}
        <ul class="lines">
          {#each details.tracks.slice(0, TRACKS) as track, i (i)}<li dir="auto">{track}</li>{/each}
          {#if (details.trackCount ?? details.tracks.length) > TRACKS}<li class="more-lines">{count.format((details.trackCount ?? details.tracks.length) - TRACKS)} more</li>{/if}
        </ul>
      {:else if details.type !== "music" && details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
    {:else if details?.type === "event"}
      {@const status = statusLabel(details.status)}
      {@const where = [details.venue, areaText(details), details.attendance === "online" ? "Online" : undefined, details.price === undefined ? undefined : ticketText(details.price)].filter((part) => part !== undefined)}
      {#if status !== undefined}<span class="status">{status}</span>{/if}
      <span class="facts" dir="auto">{eventWhen(details)}</span>
      {#if where.length > 0}<span class="topics venue" dir="auto">{where.join(" · ")}</span>{/if}
      {#if details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
    {:else if details?.type === "place"}
      {@const facts = [placeKindLabel(details.kind), areaText(details)].filter((part) => part !== undefined)}
      {@const more = [details.cuisines?.slice(0, 3).join(", "), details.priceRange, details.rating === undefined ? undefined : `★ ${scaleRating(details.rating)}`].filter((part) => part !== undefined && part !== "")}
      <span class="facts" dir="auto">{facts.join(" · ")}</span>
      {#if more.length > 0}<span class="topics venue" dir="auto">{more.join(" · ")}</span>{/if}
      {#if details.street !== undefined}<span class="blurb" dir="auto">{details.street}</span>{/if}
    {:else if details?.type === "app"}
      {@const facts = [details.kind === "game" ? "Game" : (details.category ?? "App"), details.platforms?.slice(0, 3).join(", ")].filter((part) => part !== undefined && part !== "")}
      {@const more = [appPrice(details), details.rating === undefined ? undefined : `★ ${scaleRating(details.rating)}`, details.contentRating].filter((part) => part !== undefined)}
      <span class="facts" dir="auto">{facts.join(" · ")}</span>
      {#if more.length > 0}<span class="topics venue" dir="auto">{more.join(" · ")}</span>{/if}
      {#if details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
    {:else if details?.type === "job"}
      {@const facts = [jobPlace(details), details.employment === undefined ? undefined : employmentText(details.employment)].filter((part) => part !== undefined && part !== "")}
      {@const pay = details.salary === undefined ? undefined : salaryText(details.salary)}
      {#if jobClosed(details)}<span class="status">Closed</span>{/if}
      {#if facts.length > 0}<span class="facts" dir="auto">{facts.join(" · ")}</span>{/if}
      {#if pay !== undefined}<span class="topics venue" dir="auto">{pay}</span>{/if}
      {#if details.description !== undefined}<span class="blurb" dir="auto">{details.description}</span>{/if}
    {:else if details?.type === "article"}
      {@const byline = [details.authors?.[0] ?? details.publisher, details.wordCount === undefined ? undefined : `${Math.max(1, Math.round(details.wordCount / WORDS_PER_MINUTE))} min`].filter((part) => part !== undefined)}
      {#if byline.length > 0}<span class="facts" dir="auto">{byline.join(" · ")}</span>{/if}
    {/if}
  {/if}
</div>
<span class="fill"></span>
<span class="foot">
  <span class="where">
    <SiteIcon src={urls?.icon} {site} />
    <span class="site">{site}</span>
  </span>
  <span class="spacer"></span>
  {#if row.starred}<span class="starred" title="Starred"><Icon name="star" size={12} /><span class="visually-hidden">Starred</span></span>{/if}
  {#if linkMarked(row.link)}{@const linkText = linkLabel(row.link)}<span class="link-mark" class:moved={row.link.status === "moved"} title={linkText}><Icon name={linkIcon(row.link)} size={12} /><span class="visually-hidden">{linkText}</span></span>{/if}
  <span class="date" title={rowDateTitle(row.createdAt)}>{rowDate(row.createdAt)}</span>
  {@render verbs(row)}
</span>

<style>
  .main {
    display: flex;
    flex: none;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .thumb {
    flex: none;
    height: 6rem;
    margin: -12px -13px 11px;
    overflow: hidden;
    border-bottom: 1px solid var(--line);
    border-radius: calc(var(--r-lg) - 1px) calc(var(--r-lg) - 1px) 0 0;
    background: var(--sunk);
  }

  .thumb img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .title {
    display: -webkit-box;
    overflow: hidden;
    color: inherit;
    font-size: var(--fs-lg);
    font-weight: 600;
    letter-spacing: -0.005em;
    line-height: 1.3;
    text-decoration: none;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    unicode-bidi: isolate;
  }

  .title:hover {
    text-decoration: underline;
  }

  .title.words {
    margin-bottom: 10px;
    font-weight: 400;
    letter-spacing: normal;
    line-height: 1.5;
    white-space: pre-line;
    -webkit-line-clamp: 6;
    line-clamp: 6;
  }

  .by {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    margin-bottom: 9px;
  }

  .avatar {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--accent-strong);
    color: var(--on-accent);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    line-height: 1;
  }

  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.25;
  }

  .name,
  .handle,
  .site {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-size: 12.5px;
    font-weight: 600;
  }

  .handle {
    color: var(--muted);
    font-size: 11.5px;
  }

  .brand {
    margin-bottom: 2px;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .facts {
    margin: 4px 0 7px;
    overflow: hidden;
    color: var(--text2);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lines {
    margin: 0 0 9px;
    padding: 0;
    color: var(--text2);
    font-size: 12.5px;
    line-height: 1.55;
    list-style: none;
  }

  .lines li {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .more-lines {
    color: var(--muted);
  }

  .status {
    color: var(--danger);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .answer-label {
    margin-bottom: 2px;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .code-lines {
    box-sizing: content-box;
    width: calc(100% - 16px);
    min-width: 0;
    height: calc(var(--code-lines) * 1.5em);
    margin: 0 0 9px;
    padding: 6px 8px;
    overflow: hidden;
    border-radius: var(--r-xs);
    background: var(--sunk);
    color: var(--text);
    font-family: var(--mono);
    font-size: 11.5px;
    line-height: 1.5;
    white-space: pre;
    tab-size: 4;
  }

  .blurb {
    display: -webkit-box;
    margin: 0 0 9px;
    overflow: hidden;
    color: var(--text2);
    font-size: 12.5px;
    line-height: 1.55;
    white-space: pre-line;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    unicode-bidi: isolate;
  }

  .topics {
    margin: -4px 0 9px;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .price-line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 10px;
    margin: 4px 0 9px;
    font-size: var(--fs-sm);
  }

  .price {
    font-size: 18px;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }

  .was {
    color: var(--muted);
  }

  .fill {
    flex: 1 1 0;
  }

  .foot {
    position: relative;
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: var(--ctl-h-sm);
    padding-top: 6px;
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--fs-sm);
    --icon-size: 14px;
  }

  .where {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .site {
    min-width: 0;
  }

  .spacer {
    flex: 1 1 0;
  }

  .starred {
    display: grid;
    flex: none;
    color: var(--star);
  }

  .starred :global(svg) {
    fill: currentColor;
  }

  .link-mark {
    display: grid;
    flex: none;
    color: var(--danger);
  }

  .link-mark.moved {
    color: var(--text2);
  }

  .date {
    flex: none;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  @media (forced-colors: active) {
    .avatar {
      border: 1px solid CanvasText;
    }
  }

  @media (width < 480px) {
    .title {
      margin-block: -3px;
      padding-block: 3px;
    }
  }
</style>
