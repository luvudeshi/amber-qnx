# Fonts

The dashboard uses Barlow (text) and Barlow Condensed (numerals and headings),
both by Jeremy Tribby, licensed under the SIL Open Font License 1.1. They are
served from this folder so the dashboard needs no network at runtime. Until the
files are here the page falls back to DIN Condensed / DIN Alternate and the
system sans.

Fetch them once from the Google Fonts repository:

```bash
cd host/dashboard/fonts
base=https://raw.githubusercontent.com/google/fonts/main/ofl
for f in Barlow-Regular Barlow-Medium Barlow-SemiBold; do curl -fsSLO "$base/barlow/$f.ttf"; done
for f in BarlowCondensed-SemiBold BarlowCondensed-Bold BarlowCondensed-ExtraBold; do curl -fsSLO "$base/barlowcondensed/$f.ttf"; done
curl -fsSL "$base/barlow/OFL.txt" -o OFL.txt
```
