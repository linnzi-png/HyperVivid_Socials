import { describe, expect, it } from "vitest";
import { MAX_SLIDES } from "../carousel";
import { buildCarouselPrompt, carouselRequest, cleanCarousel } from "./carousel";

const script = "Most creators post when they feel like it. Here is the weekly plan that fixed that for me.";

describe("carouselRequest", () => {
  it("accepts a normal request and trims the script", () => {
    expect(carouselRequest.parse({ script: `  ${script}  `, tone: "bold" }).script).toBe(script);
  });

  it("rejects a script that is too short or too long, and a slide count out of range", () => {
    expect(carouselRequest.safeParse({ script: "Too short.", tone: "bold" }).success).toBe(false);
    expect(carouselRequest.safeParse({ script: "x".repeat(6001), tone: "bold" }).success).toBe(false);
    expect(carouselRequest.safeParse({ script, tone: "bold", slideCount: 2 }).success).toBe(false);
    expect(carouselRequest.safeParse({ script, tone: "bold", slideCount: MAX_SLIDES + 1 }).success).toBe(false);
  });
});

describe("buildCarouselPrompt", () => {
  it("asks for the exact number of slides when one is given", () => {
    expect(buildCarouselPrompt({ script, tone: "bold", slideCount: 6 }).system).toContain("Make exactly 6 slides.");
  });

  it("lets the AI pick the number of slides otherwise, and wraps the script as material", () => {
    const { system, user } = buildCarouselPrompt({ script, tone: "friendly" });
    expect(system).toContain(`Make between 3 and ${MAX_SLIDES} slides`);
    expect(system).toContain("Tone: friendly.");
    expect(user).toBe(`<script>\n${script}\n</script>`);
  });
});

describe("cleanCarousel", () => {
  it("tidies the slides and the caption", () => {
    expect(
      cleanCarousel({
        slides: [
          { heading: " Plan your week ", body: "" },
          { heading: "", body: "" },
          { heading: "Batch it", body: " One day of filming. " },
        ],
        caption: ' "Plan once, post all week. #creator" ',
      }),
    ).toEqual({
      slides: [
        { heading: "Plan your week", body: "" },
        { heading: "Batch it", body: "One day of filming." },
      ],
      caption: "Plan once, post all week. #creator",
    });
  });

  it("returns null when fewer than two slides are usable", () => {
    expect(cleanCarousel({ slides: [{ heading: "Only one", body: "" }], caption: "x" })).toBeNull();
  });
});
