# Fonts

The dashboard uses Barlow (text) and Barlow Condensed (numerals and headings),
both by Jeremy Tribby, licensed under the SIL Open Font License 1.1. They are
served from this folder so the dashboard needs no network at runtime.

The server writes `/fonts.css` with a `@font-face` rule for each file it finds
here, so nothing 404s while the files are missing. Until they are here the
page falls back to Avenir Next / Avenir Next Condensed (macOS), then Segoe UI
and Arial Narrow.

The six files and `OFL.txt` are committed here. They came from the Google Fonts
repository; to fetch them again:

```bash
cd host/dashboard/fonts
base=https://raw.githubusercontent.com/google/fonts/main/ofl
for f in Barlow-Regular Barlow-Medium Barlow-SemiBold; do curl -fsSLO "$base/barlow/$f.ttf"; done
for f in BarlowCondensed-SemiBold BarlowCondensed-Bold BarlowCondensed-ExtraBold; do curl -fsSLO "$base/barlowcondensed/$f.ttf"; done
curl -fsSL "$base/barlow/OFL.txt" -o OFL.txt
```

Restart nothing: reload the dashboard and the new faces are used.
