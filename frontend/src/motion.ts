import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import "lenis/dist/lenis.css";

// Cinematic-but-restrained motion per the animation-systems tokens:
// power3.out eases, 0.7–1.0s reveals, 80ms staggers, one hero moment,
// scroll-triggered section reveals. Lenis drives smooth scroll synced to
// the GSAP ticker. Everything is skipped under prefers-reduced-motion.

let inited = false;

export function initMotion() {
  if (inited) return;
  inited = true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  gsap.registerPlugin(ScrollTrigger);

  const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);

  const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
  tl.from(".masthead-kicker", { opacity: 0, y: 14, duration: 0.7 })
    .from(".wordmark", { opacity: 0, y: 46, duration: 1.05 }, "-=0.35")
    .from(".wordmark-sub", { opacity: 0, y: 18, duration: 0.7 }, "-=0.65")
    .from(".tagline", { opacity: 0, y: 22, duration: 0.85 }, "-=0.55")
    .from(".hero-actions > *", { opacity: 0, y: 14, duration: 0.6, stagger: 0.09 }, "-=0.45")
    .from(".wallet-bar, .error", { opacity: 0, y: 12, duration: 0.5 }, "-=0.4");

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

  // Consist cards self-animate via .consist-enter CSS keyframes.
}
