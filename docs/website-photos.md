# Photographs on the public website

The six cards under **Why restaurants take it → What you get out of it** were
drawn illustrations until now. They are photographs.

Every one came from [Pexels](https://www.pexels.com). The Pexels licence
allows free use, including commercial use, and allows modification; it does
not require attribution. The credit is recorded anyway — here, and in each
`website_media` row's `title` — because "we are allowed to use this" is a
claim somebody will have to check one day, and the place to check it should
not be a memory.

| Card | File | Pexels photo |
|---|---|---|
| Your staff stay with your guests | `site/photos/staff-stay-with-guests.webp` | [36799163](https://www.pexels.com/photo/36799163/) |
| Fewer things to get wrong | `site/photos/fewer-mistakes.webp` | [34366572](https://www.pexels.com/photo/34366572/) |
| The table is free sooner | `site/photos/table-free-sooner.webp` | [29707940](https://www.pexels.com/photo/29707940/) |
| Every rupee has a name on it | `site/photos/every-rupee-named.webp` | [17253861](https://www.pexels.com/photo/17253861/) |
| Nothing between you and the guest | `site/photos/nothing-in-between.webp` | [36259128](https://www.pexels.com/photo/36259128/) |
| Read in the language they think in | `site/photos/their-own-language.webp` | [9345670](https://www.pexels.com/photo/9345670/) |

## What these photographs are not

They are stock photographs of other people in other restaurants. They are not
TableTap's customers, not its staff, and not its rooms. Nothing on the page
says otherwise: they sit in the benefit cards as decoration, `alt=""` and
`aria-hidden`, beside claims that stand on their own words. If a card is ever
rewritten to say "this is one of our restaurants", the photograph has to go
first.

The recordings in the showcase band are the opposite, and deliberately so:
those are the real app, recorded on the real screens, and they are labelled
"Recorded in the app".

## How they were chosen

Not by reading captions. Candidates for each card were downloaded as
thumbnails, laid out as contact sheets, and looked at; the choice was made
from the picture. Two of the first six were thrown out on that second look:

- **The dining room** had been cropped by sharp's `attention` setting, which
  decided the interesting part was a dark wall with ceiling lights and threw
  the laid tables away — under a card about a table being free sooner.
  Re-cropped from the centre.
- **The money photograph** was a US five-dollar bill, sitting under a line
  that says *Every rupee has a name on it*. Replaced with rupees.

## Sizes

Each is cropped here to 1200×840 — exactly the `aspect-[10/7]` the card
draws — and saved as WebP at quality 82, between 33 KB and 134 KB. Cropping
at this end rather than leaving it to `object-cover` means the crop was
chosen once, by someone looking at it, instead of differently on every
screen.

## They are drafts

Uploading a photograph and pointing a card at it changes the editing tables,
not the website. The public page reads one published snapshot and nothing
else. Until somebody presses **Publish** in the Super Admin panel, every
visitor still sees the drawings.
