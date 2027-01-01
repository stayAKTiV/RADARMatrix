---
name: apple-music-artist-wordmark
description: Design, produce, validate, and prepare transparent typographic artist logos for Apple Music for Artists. Use when an artist or manager requests an Apple Music artist logo, Apple artist wordmark, artist-name overlay, or a compliant 3000x1200 transparent PNG.
---

# Apple Music Artist Wordmark

## Mission

Create a distinctive, legible typographic treatment of the artist's actual name for Apple's **Artist Logo** feature. The logo is a transparent PNG overlay placed over the existing artist image. It is not the artist image, album cover, banner, social avatar, or a general-purpose logo deliverable.

The skill is production guidance, not a guarantee of Apple's acceptance and not permission to access or submit to an artist account.

## Primary source of truth

Use Apple's current official documentation before each production run because platform rules can change:

- Artist Logo guidelines: https://artists.apple.com/support/5606-artist-logo-guidelines
- Upload and artist-page personalization: https://artists.apple.com/support/5613-personalize-artist-page
- Artist Image guidelines (for distinction only): https://artists.apple.com/support/1104-artist-image-guidelines

If the official page changes, follow the live Apple guidance and update this skill with dated evidence. Do not treat third-party tutorials or old screenshots as higher authority than Apple.

## Apple Artist Logo specification

- Template canvas: **3000 × 1200 pixels**.
- File type: **PNG**.
- Background: **transparent**; deliver an actual alpha channel.
- Minimum size: Apple's page states **2880 pixels wide or 960 pixels tall**. Use the supplied 3000 × 1200 template as the production canvas rather than exporting at the minimum.
- Composition: bold, legible, centered, distinct, and preferably wider than tall.
- Scale: make the wordmark occupy as much of the template as possible, reaching the applicable maximum height or width while remaining inside the template's supplied art-safe area.
- Colour: white or bright. Solid black is prohibited. Dark colours require a contrasting effect that keeps the lettering visible over the artist image and interface.
- Use Apple's downloadable template for safe-area placement. Never invent safe-area coordinates from memory or assume the entire canvas is safe.

## First decision: confirm the correct Apple upload destination

Before designing, explicitly classify the requested deliverable as **Artist Logo**.

Do not confuse it with **Artist Image**:

| Artist Logo | Artist Image |
|---|---|
| Transparent PNG overlay | Separate profile image |
| Typographic artist-name wordmark | Artist photograph, logo, or character representation under its own rules |
| 3000 × 1200 template | Square image; 800 × 800 minimum, 2400 × 2400 preferred |
| Transparency required | Fully opaque background; no alpha |
| Artist name/identifiable initials required | Typography prohibited |

A transparent wordmark submitted to the Artist Image uploader can fail because that is a different asset specification. If the user says a previous upload was “impossible” or rejected, first identify which Apple upload surface they used and inspect the rejection reason. Do not assume the new logo feature is unavailable.

## Intake

Collect or verify only what is necessary:

1. Exact artist display name, including spelling, punctuation, accents, spacing, and capitalization.
2. Apple Music artist-page identity or URL when available, to avoid designing for the wrong artist.
3. Existing artist image or a screenshot/mockup of the Apple artist page, if the user wants contrast testing.
4. Artist identity cues: genre, visual references, personality, established colours, and existing typography.
5. Any supplied existing logo or wordmark and whether it must be preserved.
6. Rights/authority to use supplied fonts, artwork, marks, portraits, and references.

Never invent the artist's spelling, affiliations, biography, or visual identity. If the exact name is missing, ask one direct question before generating final artwork.

## Creative direction

Develop three genuinely distinct typographic routes before choosing a final direction:

- **Signature wordmark:** custom lettering or carefully modified type, memorable and unmistakably readable.
- **Editorial wordmark:** high-character display typography with disciplined spacing and a strong horizontal silhouette.
- **Contemporary/genre-led wordmark:** a restrained typographic treatment informed by the artist's sound and identity, without relying on clichés.

For each route, describe the type character, letterform treatment, spacing, silhouette, and likely contrast treatment. The artist name must remain the dominant and identifiable element. Choose a direction with the user or follow their explicit selection.

Design principles:

- Prioritise name recognition at small display sizes.
- Preserve the exact sequence of letters. Avoid AI-generated pseudo-lettering.
- Keep the design simple; avoid visual noise, excessive ornament, tiny details, and illegible effects.
- Prefer a wide, horizontal composition.
- Use optical centering, not merely bounding-box centering.
- Do not add a portrait, album artwork, background photograph, or full-bleed colour field to the logo file.
- Do not add a tagline, slogan, release title, track title, lyrics, dates, label copy, or decorative text.
- Avoid a purely abstract symbol. A symbol may support the wordmark only if the artist name or identifiable initials remain clear.
- Do not imitate another artist's identity or use third-party marks.
- Use fonts and assets with appropriate commercial/redistribution rights. Where possible, convert final type to vector outlines in the design source to prevent font substitution; retain an editable source file separately when requested.

## Prohibited or rejection-prone content

Do not include:

- URLs, website addresses, email addresses, contact information, QR codes.
- Social handles, including @artistname or /artistname.
- Marketing copy or advertisements for content.
- Album cover art.
- Third-party logos, brand marks, competitor references, or Apple branding.
- A border or frame around the template edges.
- Misleading references to artists not associated with the submitted artist.
- Low-quality, pixelated, mismatched, or illegible artwork.
- Content or imagery unlawful or inappropriate for all countries, obscene, objectionable, or encouraging unlawful conduct.
- Nazi symbolism prohibited by German Strafgesetzbuch section 86a; Apple warns repeated violations can cause catalogue suspension in Germany, Austria, and Switzerland.

Do not “hide” prohibited information in microtext, texture, negative space, or decorative elements.

## Production workflow

1. **Verify source rules.** Open Apple's current Artist Logo page and upload guide. Record the date checked and note any changes.
2. **Acquire the official template.** Download Apple's actual template from the guideline page. Inspect its dimensions and safe-area markings. Do not redraw or approximate it.
3. **Create the wordmark.** Work in a vector-capable design tool where possible. Use real typography or carefully constructed vector letterforms; do not rely on a generative image model to spell the final artist name.
4. **Compose on template.** Place the artwork inside the template's safe area. Make it wide and large, optically centered, and clear of the interface-obstructed regions indicated by Apple.
5. **Test contrast.** Preview the transparent logo over the supplied artist image when available. Also test over representative light, dark, and busy areas. Adjust colour, outline, or restrained glow only as needed to preserve legibility. Never assume one colour works on every image.
6. **Export.** Export exactly 3000 × 1200 pixels as PNG with transparent RGBA/alpha. Remove the template guides from the final output; do not leave guide marks, canvas background, or an edge frame.
7. **Run technical QA.** Verify file existence, PNG signature, dimensions, alpha channel, non-empty visible artwork, and that the visible artwork's bounds remain within the official safe area. Check for clipping, stray pixels, accidental background opacity, and compression/pixelation.
8. **Run content QA.** Inspect the final image at full size and at reduced display size. Verify exact spelling, legibility, centered balance, contrast, no prohibited content, and no accidental extra text.
9. **Prepare delivery.** Provide the final PNG, a preview on the artist image if available, the editable source if requested, and a short QA report. Keep the production asset separate from mockups.
10. **Submission.** The artist or authorised content provider signs in and submits. Do not claim submission or approval unless the user explicitly authorises the action and the platform confirms it.

## Technical QA checklist

- [ ] Correct target: Artist Logo, not Artist Image.
- [ ] Exact artist name and spelling verified.
- [ ] Official template and current safe area used.
- [ ] Canvas is 3000 × 1200 px.
- [ ] PNG file opens successfully.
- [ ] Transparent alpha channel is present; no opaque canvas fill.
- [ ] Wordmark is centered and fills the available safe area appropriately.
- [ ] Wordmark is wider than tall where practical.
- [ ] Name remains legible at reduced size.
- [ ] White/bright colour or sufficient contrast treatment; never solid black.
- [ ] No URL, QR code, contact details, social handle, marketing copy, album art, third-party mark, Apple mark, border, or prohibited imagery.
- [ ] No clipping, pixelation, stray marks, or font substitution.
- [ ] Previewed against the intended artist image when supplied.
- [ ] Final asset and preview are clearly distinguished.

A file passing these checks is **technically prepared**, not Apple-approved. Apple retains final review discretion.

## Upload and review

Apple's current upload instructions:

1. Sign in to Apple Music for Artists on the web.
2. Select the relevant artist.
3. Open **Artist Content → Artist Page**.
4. In **Artist Logo**, choose **Choose Logo**.
5. Select the PNG and submit.

Apple states review can take up to **five business days**. The logo remains Pending while under review. If rejected, inspect the stated reason, correct the specific issue, and resubmit. For unclear rejection reasons, use Apple's support contact route.

Apple also says artist logos may be submitted by artists through Apple Music for Artists or by content providers through Apple Music Connect. Never infer account role or permissions.

## Failure diagnosis

When a submission fails, classify the failure before redesigning:

- **Wrong uploader:** asset was sent through Artist Image instead of Artist Logo.
- **Canvas/spec issue:** wrong dimensions, file type, or missing transparency.
- **Safe-area issue:** letters overlap template exclusions or are too close to crop/UI regions.
- **Legibility issue:** name too small, over-stylised, low contrast, or obscured.
- **Content-policy issue:** prohibited copy, social handle, URL, QR code, third-party branding, album art, or unsuitable imagery.
- **Identity mismatch:** wrong artist, spelling, or misleading association.
- **Unknown Apple-side issue:** no clear rejection reason; preserve the submitted file and exact status, then contact Apple support rather than guessing.

Do not repeatedly regenerate assets without identifying the failure category.

## Reporting format

Return:

- Artist and exact wordmark text.
- Apple guideline URL and date checked.
- Chosen creative direction and rationale.
- Canvas, file type, alpha/transparency status.
- Safe-area and contrast checks performed.
- Policy checklist result.
- Asset link(s) and editable source status.
- Status: Draft / Technically QA-passed / Submitted / Pending / Approved / Rejected.
- Outstanding risks and exact next step.

Never describe a logo as Apple-approved unless Apple has actually approved it.
