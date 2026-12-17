/**
 * design_direction: a distinctive, current look to build a website or app in,
 * so Kojy stops producing the same plain white page with a blue button.
 * OWNERSHIP: apps/runner/src/agent
 *
 * It picks one of several art directions (colours, font pair with the link to
 * load them, layout idea, signature details, motion rules) from the topic and
 * mood, hands back starter CSS tokens, and adds a short craft checklist.
 * Kept out of the always-sent instructions (each token there is paid on every
 * AI request): it only costs anything when a design is being made.
 */

import type { ToolSpec } from "./groq.js";
import type { ToolResult } from "./tools.js";

type Args = Record<string, unknown>;

export const DESIGN_TOOL_SPECS: ToolSpec[] = [
  {
    type: "function", function: {
      name: "design_direction",
      description: "BEFORE designing any website, landing page, dashboard or web app: get a distinctive, modern art direction (palette, font pair + link, layout idea, signature details, motion, starter CSS) matched to the topic and mood, plus a craft checklist. Avoids the generic look. Then build it, screenshot it (desktop + mobile), and fix what looks off. mood: e.g. 'dark', 'playful', 'luxury', 'minimal', 'techy', 'warm', 'bold', 'retro'.",
      parameters: { type: "object", properties: { topic: { type: "string", description: "what the site is for, e.g. 'bakery in Lisbon', 'Highrise bot dashboard', 'indie game'" }, mood: { type: "string", description: "optional style words" }, avoid: { type: "string", description: "a direction name to NOT use (e.g. the one used last time)" } }, required: ["topic"] },
    },
  },
];

interface Direction {
  id: string; name: string; fits: RegExp; vibe: string;
  colors: Record<string, string>; fonts: { heading: string; body: string; link: string };
  layout: string; signature: string[]; motion: string;
}

export const DIRECTIONS: Direction[] = [
  {
    id: "editorial", name: "Editorial minimal", fits: /minimal|clean|editorial|portfolio|photograph|studio|architect|magazine|blog|writer|journal|art|gallery|fashion/i,
    vibe: "A printed magazine on screen: confident whitespace, huge serif headlines, hairline rules, one quiet accent.",
    colors: { bg: "#f6f3ee", ink: "#14130f", muted: "#6b665c", line: "#d9d3c7", accent: "#c8432b" },
    fonts: { heading: "'Fraunces', Georgia, serif", body: "'Inter Tight', system-ui, sans-serif", link: "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..700&family=Inter+Tight:wght@400;500;600&display=swap" },
    layout: "12-column grid with deliberately empty columns; a giant headline (clamp 3rem→9rem) hugging the left edge, small caps labels, asymmetrical image/text pairs, numbered sections (01 / 02).",
    signature: ["hairline 1px dividers between every section", "oversized italic serif word inside headlines", "images with no radius and a tiny caption beneath", "cursor-following underline on links"],
    motion: "slow fades + 12px rises on scroll (700ms ease-out), images reveal with a clip-path wipe; nothing bounces.",
  },
  {
    id: "aurora-dark", name: "Aurora dark glass", fits: /dark|tech|ai|saas|software|app|startup|dashboard|crypto|cyber|dev|code|bot|data|futur/i,
    vibe: "Near-black canvas with soft glowing colour fields, frosted-glass cards and razor-sharp type — premium software feel.",
    colors: { bg: "#07080d", surface: "rgba(255,255,255,.04)", ink: "#eef0f6", muted: "#8a90a6", line: "rgba(255,255,255,.09)", accent: "#7c8cff", accent2: "#35e0c2" },
    fonts: { heading: "'Geist', 'Inter', sans-serif", body: "'Inter', system-ui, sans-serif", link: "https://fonts.googleapis.com/css2?family=Geist:wght@400..800&family=Inter:wght@400;500;600&display=swap" },
    layout: "Centered hero with a big gradient-text headline over a blurred radial glow; a bento grid (mixed 1x1/2x1/2x2 tiles) for features; sticky blurred navbar; a wide product mock/screenshot with a glowing border.",
    signature: ["radial-gradient glows behind sections (blur 120px, 30% opacity)", "1px inner borders via box-shadow: inset 0 0 0 1px var(--line)", "gradient border on the primary card", "tiny mono labels (JetBrains Mono) above headings"],
    motion: "cards lift 4px and brighten border on hover; hero glow drifts slowly (20s loop); scroll-driven fade-ups with animation-timeline: view().",
  },
  {
    id: "brutalist", name: "Neo-brutalist pop", fits: /bold|brutal|creative|agency|youth|music|festival|gen ?z|indie|game|quirky|zine|punk|loud/i,
    vibe: "Loud and honest: flat saturated colour blocks, thick black outlines, hard offset shadows, chunky type.",
    colors: { bg: "#fff6e0", ink: "#111111", muted: "#4a4a4a", line: "#111111", accent: "#ff5c39", accent2: "#3d5afe", accent3: "#ffd23f" },
    fonts: { heading: "'Space Grotesk', sans-serif", body: "'Space Grotesk', sans-serif", link: "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;700&display=swap" },
    layout: "Blocky sections in different flat colours, each card with a 3px black border and box-shadow: 6px 6px 0 #111; marquee strip of keywords; rotated stickers; tight oversized uppercase headings.",
    signature: ["hard shadows that collapse to 0 on :active (button 'presses')", "a scrolling marquee band between sections", "sticker badges rotated -4deg", "monochrome halftone or noise textures on images"],
    motion: "snappy 120ms transforms, buttons translate(4px,4px) when pressed, marquee 25s linear; no fades.",
  },
  {
    id: "bento-soft", name: "Soft bento", fits: /friendly|health|wellness|kids|education|learn|family|community|nonprofit|service|clinic|food|bakery|cafe|restaurant|shop|store|pet/i,
    vibe: "Warm, rounded and approachable: pastel panels, generous radii, soft shadows, big friendly type.",
    colors: { bg: "#fbf8f3", surface: "#ffffff", ink: "#23211f", muted: "#76706a", line: "#ece5da", accent: "#ff7a59", accent2: "#7bc6a4", accent3: "#ffd9a8", accent4: "#cdd7ff" },
    fonts: { heading: "'Bricolage Grotesque', sans-serif", body: "'DM Sans', system-ui, sans-serif", link: "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..800&family=DM+Sans:wght@400;500;700&display=swap" },
    layout: "Everything lives in rounded tiles (radius 28px) of different pastel fills arranged as a bento grid; the hero is one big tile with a photo bleeding off its edge; pill buttons; emoji-free icon set (Lucide).",
    signature: ["tiles with 2-3 pastel fills, never white-on-white", "photo cut into a blob or arch shape (border-radius: 999px 999px 24px 24px)", "pill nav floating in the middle of the top edge", "tiny 'handwritten' accent text (Caveat) used once"],
    motion: "tiles spring up on hover (scale 1.02, 250ms cubic-bezier(.2,.9,.3,1.3)); staggered load-in of tiles 60ms apart.",
  },
  {
    id: "terminal", name: "Terminal neon", fits: /hack|terminal|retro|arcade|pixel|cyber|mono|dev tool|cli|bot|gaming|esports|synth|vapor/i,
    vibe: "A hacker's control room: monospace everywhere, phosphor-green or magenta on black, grids, scanlines (subtle!).",
    colors: { bg: "#06090a", surface: "#0d1417", ink: "#d7ffe9", muted: "#5f8b79", line: "#16302a", accent: "#2dff9a", accent2: "#ff3df2" },
    fonts: { heading: "'JetBrains Mono', monospace", body: "'JetBrains Mono', monospace", link: "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&display=swap" },
    layout: "Window-chrome panels (title bar with three dots), a typing-animated hero command, ASCII/box-drawing dividers, dense two-column info panels, status bar footer.",
    signature: ["blinking block cursor after the headline", "faint grid background (linear-gradient lines, 40px)", "text-shadow glow on accent text (0 0 12px)", "pixel/8-bit icons or inline SVG with crispEdges"],
    motion: "typewriter reveal with steps(), glitch jitter on hover (2 frames), sparse; respect prefers-reduced-motion.",
  },
  {
    id: "luxe", name: "Luxe noir & gold", fits: /luxury|premium|hotel|jewel|watch|wine|spa|boutique|wedding|real estate|car|elegant|fine|exclusive/i,
    vibe: "Quiet luxury: deep black or ink green, champagne metallic accent, wide letter-spacing, slow cinematic imagery.",
    colors: { bg: "#0c0b0a", surface: "#151311", ink: "#f2ece0", muted: "#9b9283", line: "#2a2622", accent: "#c9a96a" },
    fonts: { heading: "'Cormorant Garamond', serif", body: "'Jost', sans-serif", link: "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300..700;1,300..600&family=Jost:wght@300;400;500&display=swap" },
    layout: "Full-bleed photography with a dark gradient scrim, headline centred in light-weight serif, tiny uppercase tracking-wide nav, lots of vertical air (section padding ≥ 140px), thin gold rules.",
    signature: ["gold gradient text only on one word per page", "letter-spacing .2em uppercase micro-labels", "slow Ken-Burns zoom on hero image", "outlined (not filled) buttons with a gold hairline"],
    motion: "everything slow: 900-1200ms eases, parallax on hero image, no hover bounce — only fades and underline draws.",
  },
  {
    id: "swiss", name: "Swiss grid", fits: /corporate|finance|law|consult|b2b|enterprise|institution|report|docs|documentation|science|research|academic|engineering/i,
    vibe: "Rational and sharp: strict grid, one accent colour, big numerals, objective photography, Helvetica-like type.",
    colors: { bg: "#ffffff", ink: "#0a0a0a", muted: "#6a6a6a", line: "#e3e3e3", accent: "#0050ff" },
    fonts: { heading: "'Inter Tight', 'Helvetica Neue', sans-serif", body: "'Inter', sans-serif", link: "https://fonts.googleapis.com/css2?family=Inter+Tight:wght@500;600;700;800&family=Inter:wght@400;500&display=swap" },
    layout: "Visible 12-col grid logic: left rail with section labels, content on the right; giant stat numbers (clamp 4rem→10rem); tables and lists styled with ruled lines; images in strict ratios (4:5, 16:9).",
    signature: ["huge numerals for facts (e.g. 98%)", "a single saturated accent used for links and one highlight block", "row-based lists with arrows that slide on hover", "monochrome photography"],
    motion: "minimal: 200ms colour/underline transitions, numbers count up once when visible.",
  },
  {
    id: "organic", name: "Warm organic", fits: /nature|outdoor|garden|farm|eco|green|sustain|coffee|tea|yoga|craft|ceramic|handmade|travel|adventure|plant|earth/i,
    vibe: "Earthy and tactile: clay, moss and sand tones, paper grain, rounded serif, hand-drawn touches.",
    colors: { bg: "#f1ead9", surface: "#e8dfc9", ink: "#2b2a1f", muted: "#6f6a53", line: "#d5cbb0", accent: "#4a6b3a", accent2: "#c26a3d" },
    fonts: { heading: "'Young Serif', serif", body: "'Figtree', sans-serif", link: "https://fonts.googleapis.com/css2?family=Young+Serif&family=Figtree:wght@400;500;600&display=swap" },
    layout: "Overlapping organic shapes (SVG blobs) behind photos, wavy section dividers (inline SVG), tilted polaroid-style images, big friendly headings with a hand-drawn underline.",
    signature: ["SVG noise/grain overlay at 6% opacity", "wavy dividers between sections", "photos in arch and blob masks", "a hand-drawn SVG squiggle under key words"],
    motion: "gentle float (translateY ±6px, 6s) on shapes, photos tilt straight on hover.",
  },
  {
    id: "gradient-pop", name: "Vivid gradient pop", fits: /social|creator|event|launch|promo|app|mobile|fun|party|music|stream|vtuber|highrise|community|discord/i,
    vibe: "Energetic and youthful: rich multi-stop gradients, rounded shapes, big bouncy type, sticker-like UI.",
    colors: { bg: "#120a2b", surface: "#1d1245", ink: "#fff8ff", muted: "#b9a8e8", line: "#35276b", accent: "#ff4fa3", accent2: "#ffb44f", accent3: "#4fd8ff" },
    fonts: { heading: "'Bricolage Grotesque', sans-serif", body: "'Plus Jakarta Sans', sans-serif", link: "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600..800&family=Plus+Jakarta+Sans:wght@400;500;700&display=swap" },
    layout: "Deep violet base with 3-stop gradient headlines and mesh-gradient blobs; large rounded cards with emoji-free illustrated icons; floating UI cards that overlap the hero; a chunky pill CTA with glow.",
    signature: ["mesh gradient built from 3 blurred radial-gradients", "CTA with a gradient border and coloured glow shadow", "floating avatar/chip cards at slight angles", "numbered steps in oversized outline numerals"],
    motion: "elements float on offset loops, CTA pulses softly, cards tilt toward the cursor (max 6deg).",
  },
];

/** The direction for a topic and mood: best word match, ties and no-match varied by the topic's own letters (not always the same). */
export function pickDirection(topic: string, mood = "", avoid = ""): Direction {
  const text = `${topic} ${mood}`;
  const pool = DIRECTIONS.filter((d) => d.id !== avoid && d.name.toLowerCase() !== avoid.toLowerCase());
  const scored = pool.map((d) => ({ d, n: (text.match(new RegExp(d.fits.source, "gi")) ?? []).length })).sort((a, b) => b.n - a.n);
  const best = scored.filter((x) => x.n === scored[0]!.n);
  const seed = [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) + Math.floor(Date.now() / 3_600_000);
  return best[seed % best.length]!.d;
}

const CHECKLIST = `CRAFT CHECKLIST (what separates a designed site from a template):
1. One idea per section and one focal point; a clear hierarchy (3 text sizes at most per block). Real, specific copy — no lorem ipsum, no "Welcome to our website".
2. Spacing rhythm on a 4/8px scale; section padding clamp(4rem, 10vw, 9rem); line length ≤ 68ch; text-wrap: balance on headings.
3. Type: the fonts above (load the <link>, add preconnect), fluid sizes with clamp(), tight leading on big headings (1.0-1.1), body 1.6.
4. Colour from the palette only; derive tints with color-mix(in oklch, …). Never pure #000 on pure #fff. Contrast ≥ 4.5:1.
5. Real photography via image_search + download_image (never hot-link, never guess URLs); consistent aspect ratios; object-fit: cover; width/height set; loading=lazy below the fold.
6. Icons: inline SVG (Lucide-style, 1.5px stroke) — not emoji. One radius value family, one shadow family.
7. Every interactive thing has hover, :focus-visible and :active states; buttons ≥ 44px tall; motion respects prefers-reduced-motion.
8. Modern CSS: custom properties, @layer, clamp(), min(), grid + subgrid, container queries, :has(), aspect-ratio, dvh, scroll-driven animations (animation-timeline: view()), @starting-style, view transitions, backdrop-filter, light-dark().
9. Mobile first: design the 390px layout first, then widen; no horizontal scroll; tap targets ≥ 44px.
10. Finish: <title>, meta description, OG tags, favicon (inline SVG data URI), sensible footer, 404-safe links.
AVOID: purple-to-blue gradient on white + three identical feature cards + stock handshake photo; centered everything; blue default links; drop shadows on everything; more than 2 font families.
LOOP: write → screenshot device=both → fix every ✗ and anything that looks off in the picture (cramped, unbalanced, boring) → check_images → screenshot again. Don't stop at the first draft.`;

export function describeDirection(d: Direction): string {
  const css = `:root{
${Object.entries(d.colors).map(([k, v]) => `  --${k}: ${v};`).join("\n")}
  --font-head: ${d.fonts.heading};
  --font-body: ${d.fonts.body};
  --step-0: clamp(1rem, .95rem + .25vw, 1.125rem);
  --step-2: clamp(1.5rem, 1.2rem + 1.5vw, 2.25rem);
  --step-4: clamp(2.4rem, 1.5rem + 4.5vw, 5rem);
  --step-6: clamp(3.2rem, 1.5rem + 8vw, 9rem);
  --space: clamp(4rem, 10vw, 9rem);
  --radius: 14px;
}
*{box-sizing:border-box} html{color-scheme:${d.colors.bg && /^#(0|1)/i.test(d.colors.bg) ? "dark" : "light"}}
body{margin:0;background:var(--bg);color:var(--ink);font:400 var(--step-0)/1.6 var(--font-body);-webkit-font-smoothing:antialiased}
h1,h2,h3{font-family:var(--font-head);line-height:1.04;letter-spacing:-.02em;text-wrap:balance;margin:0}
img{max-width:100%;display:block}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;
  return `DIRECTION: ${d.name} (${d.id})
Vibe: ${d.vibe}
Palette: ${Object.entries(d.colors).map(([k, v]) => `${k} ${v}`).join(" · ")}
Fonts: headings ${d.fonts.heading}; body ${d.fonts.body}
  <link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${d.fonts.link}">
Layout: ${d.layout}
Signature details (use at least three): ${d.signature.map((x) => `\n  - ${x}`).join("")}
Motion: ${d.motion}

Starter CSS:
${css}

${CHECKLIST}`;
}

export async function runDesignTool(name: string, args: Args): Promise<ToolResult | null> {
  if (name !== "design_direction") return null;
  const topic = typeof args.topic === "string" ? args.topic : "";
  const d = pickDirection(topic, typeof args.mood === "string" ? args.mood : "", typeof args.avoid === "string" ? args.avoid : "");
  return { ok: true, output: describeDirection(d), summary: `Design direction: ${d.name}` };
}
