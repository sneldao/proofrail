import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import "lenis/dist/lenis.css";

// Cinematic-but-restrained motion per the animation-systems tokens:
// power3.out eases, 0.7–1.1s reveals, small staggers, one hero moment,
// scroll-scrubbed route progress. Lenis drives smooth scroll synced to the
// GSAP ticker. Everything is skipped under prefers-reduced-motion.

let inited = false;

// Split text nodes into per-character inline-block spans so the wordmark can
// assemble letter by letter. Element children are walked recursively.
function splitChars(root: HTMLElement): HTMLElement[] {
  const chars: HTMLElement[] = [];
  const walk = (node: ChildNode) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const frag = document.createDocumentFragment();
      for (const ch of node.textContent ?? "") {
        if (ch === " ") {
          frag.appendChild(document.createTextNode(" "));
          continue;
        }
        const s = document.createElement("span");
        s.className = "wm-char";
        s.textContent = ch;
        frag.appendChild(s);
        chars.push(s);
      }
      node.replaceWith(frag);
    } else if (node instanceof HTMLElement) {
      [...node.childNodes].forEach(walk);
    }
  };
  [...root.childNodes].forEach(walk);
  return chars;
}

export function initMotion() {
  if (inited) return;
  inited = true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  gsap.registerPlugin(ScrollTrigger);

  const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);

  // --- hero: the wordmark assembles character by character ---
  const wm = document.querySelector<HTMLElement>(".wordmark");
  const chars = wm ? splitChars(wm) : [];

  const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
  tl.from(".masthead-kicker", { opacity: 0, y: 14, duration: 0.7 })
    .from(
      chars.length ? chars : ".wordmark",
      { opacity: 0, y: 44, rotate: 5, duration: 0.9, stagger: 0.035 },
      "-=0.35",
    )
    .from(".wordmark-sub", { opacity: 0, y: 18, duration: 0.7 }, "-=0.6")
    .from(".tagline", { opacity: 0, y: 22, duration: 0.85 }, "-=0.55")
    .from(".hero-actions > *", { opacity: 0, y: 14, duration: 0.6, stagger: 0.09 }, "-=0.45")
    .from(".hero-art", { opacity: 0, scale: 0.92, duration: 1.1 }, "-=0.9")
    .from(".wallet-bar, .error", { opacity: 0, y: 12, duration: 0.5 }, "-=0.4")
    .from(".ticker", { opacity: 0, y: -10, duration: 0.6 }, "-=0.4");

  // --- scroll reveals for section furniture ---
  gsap.utils.toArray<HTMLElement>(".reveal").forEach((el) => {
    gsap.fromTo(
      el,
      { opacity: 0, y: 28 },
      {
        opacity: 1,
        y: 0,
        duration: 0.9,
        ease: "power3.out",
        scrollTrigger: { trigger: el, start: "top 88%", once: true },
      },
    );
  });

  // --- the route: progress bar scrubs across the mechanism scene while
  // each ledger cell punches in like a stamp being applied ---
  gsap.to(".route-progress-fill", {
    scaleX: 1,
    ease: "none",
    scrollTrigger: {
      trigger: ".route-scene",
      start: "top 78%",
      end: "bottom 55%",
      scrub: 0.6,
    },
  });

  gsap.utils.toArray<HTMLElement>(".line-cell").forEach((cell, i) => {
    gsap.fromTo(
      cell,
      { opacity: 0, y: 26, scale: 0.95 },
      {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.75,
        ease: "power3.out",
        delay: i * 0.1,
        scrollTrigger: { trigger: cell, start: "top 90%", once: true },
      },
    );
  });
}
