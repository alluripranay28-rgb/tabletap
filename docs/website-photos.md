# Photographs on the public website

> **These twelve photographs are no longer on the site.** A brand kit
> arrived afterwards, and the twelve cards now carry drawings made from it
> — see `docs/brand.md`. The photographs are still in the `website-media`
> bucket under `site/photos/`, with their rows marked `is_active = false`
> so the media picker stops offering them. Nothing below has been changed:
> it is the record of what was there, where it came from and what it was
> allowed to claim, which is exactly what would be needed to put any of it
> back.

Twelve cards — the six under **On the floor → What changes on the floor**
and the six under **Why restaurants take it → What you get out of it** —
were drawn illustrations until now. They are photographs.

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

| On the floor | File | Pexels photo |
|---|---|---|
| Nobody waits to be noticed | `site/photos/nobody-waits.webp` | [5086778](https://www.pexels.com/photo/5086778/) |
| The order is in the kitchen before you cross the floor | `site/photos/kitchen-hears-it.webp` | [13971183](https://www.pexels.com/photo/13971183/) |
| Your staff are called by name, not by shouting | `site/photos/called-by-name.webp` | [35195184](https://www.pexels.com/photo/35195184/) |
| The bill comes before they ask a second time | `site/photos/bill-at-the-table.webp` | [34006880](https://www.pexels.com/photo/34006880/) |
| Join tables, split a bill, move a party | `site/photos/tables-that-move.webp` | [5638732](https://www.pexels.com/photo/5638732/) |
| What the day did, before you open tomorrow | `site/photos/the-days-figures.webp` | [4350166](https://www.pexels.com/photo/4350166/) |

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

The floor band cost three attempts on one card. *The bill comes before they
ask a second time* is a promise that nobody waits for a card machine to be
carried over — and stock photography of restaurant payment is almost
entirely card machines being carried over. The first choice had a waiter
holding one out to a seated guest. The second avoided the machine but was a
food-truck counter: nobody seated, no table, and the card is about asking
from where you sit. The third is the table itself with the code on it,
which is where the order and the bill both live.

The six floor photographs were also chosen to be distinct from the six
above them. The benefit band already carries a waiter at a table, a phone
with a menu, an empty dining room, rupees, a code on a table and a shared
meal; two bands of restaurant photographs that rhyme read as one band
printed twice.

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
