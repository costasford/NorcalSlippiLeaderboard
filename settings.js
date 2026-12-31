module.exports = {
  // Base application title used in document.title
  title: 'Norcal Ranked Slippi Leaderboard',

  // Used for the meta description and Open Graph/Twitter card tags -
  // matters for how the link previews when shared (e.g. in Discord).
  description: "Live leaderboard of NorCal Melee players' Slippi ranked stats - ratings, ranks, and character usage, updated every 8 minutes.",

  // Custom domain. The production build writes it to a CNAME file in dist/,
  // which `npm run deploy` publishes with the site - GitHub Pages reads that
  // file to serve the site here. (The gh-pages branch is replaced on every
  // deploy, so the file has to come from the build, not be added by hand.)
  cname: 'nsl.costasford.com',

  // Full site URL: webpack's output.publicPath (where built assets load
  // from) and the Open Graph og:url/og:image base for link previews.
  repoPath: 'https://nsl.costasford.com/',

  // Leaderboard data is fetched at runtime from a small cron job that
  // writes JSON here every 8 minutes, rather than baked into the build.
  // api.costasford.com is the droplet's long-term name (the older sslip.io
  // names still work, but Xfinity's network filter blocklisted one of them).
  dataBaseUrl: 'https://api.costasford.com/leaderboard',

  // Tag add/remove requests POST here - a small self-hosted service that
  // forwards them to a private Discord channel, so visitors don't need a
  // GitHub account to ask for a tag change (see tag-request-api/).
  tagRequestUrl: 'https://api.costasford.com/tag-request',
};
