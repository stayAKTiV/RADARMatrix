# RADARMatrix Icon System

## Decision

RADARMatrix Console adopts **Hugeicons Free — Stroke Rounded** as its primary icon family. The React integration uses `@hugeicons/react` and `@hugeicons/core-free-icons`. Both free packages and the free icon pack are MIT-licensed; do not import Hugeicons Pro packages unless a valid Pro licence is separately procured.

## Visual rules

- Use the shared `src/design/radar-icons.tsx` registry as the canonical entry point.
- Default to `currentColor`, 1.5px stroke, and the native 24px icon grid.
- Use the existing RADAR palette: white/silver/neutral grey on the black interface.
- Keep icon sizing consistent: 16–18px for navigation and compact controls; 20–24px for prominent module actions.
- Use icons to clarify labels, not replace critical text.
- Preserve visible keyboard focus, accessible names on icon-only buttons, and adequate hit targets.
- Avoid mixing multiple icon families in the same navigation group. Existing Lucide usage outside the primary navigation can be migrated incrementally after visual and build verification.

## Current adoption

Hugeicons is active in the primary overview, agent, skills, control-centre and notification glyphs. The remaining console and IDE icons retain their existing Lucide implementation for this first refinement slice.

## Extension rule

New Hugeicons imports must be added to the shared registry and reviewed for free-pack availability. Never import `@hugeicons-pro/*` in this repository without an explicit licence decision.
