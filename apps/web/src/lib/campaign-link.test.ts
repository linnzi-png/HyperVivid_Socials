import { describe, expect, it } from "vitest";
import { campaignLink, linkLabel, withLink } from "./campaign-link";
import { BODY_MAX } from "./carousel";
import { SCENE_BODY_MAX } from "./video";

describe("campaignLink", () => {
  it("adds https to a bare address and drops a lone trailing slash", () => {
    expect(campaignLink("resumereadyhq.com")).toBe("https://resumereadyhq.com");
    expect(campaignLink("  https://resumereadyhq.com/  ")).toBe("https://resumereadyhq.com");
    expect(campaignLink("http://resumereadyhq.com/pricing?plan=pro")).toBe("https://resumereadyhq.com/pricing?plan=pro");
  });

  it("turns down what isn't a web address", () => {
    for (const bad of ["", "   ", "resume ready", "localhost", "javascript://alert(1)", "ftp://example.com", "mailto:me@example.com"]) {
      expect(campaignLink(bad), bad).toBeNull();
    }
  });

  it("turns down an address with a sign-in in it", () => {
    expect(campaignLink("https://me:secret@example.com")).toBeNull();
  });

  it("turns down an address longer than the limit", () => {
    expect(campaignLink(`example.com/${"a".repeat(300)}`)).toBeNull();
  });
});

describe("linkLabel", () => {
  it("shows the address the way people say it", () => {
    expect(linkLabel("https://www.resumereadyhq.com")).toBe("resumereadyhq.com");
    expect(linkLabel("https://resumereadyhq.com/start/")).toBe("resumereadyhq.com/start");
  });
});

describe("withLink", () => {
  const link = "https://resumereadyhq.com";
  const post = {
    slides: [
      { heading: "5 careers", body: "Swipe through." },
      { heading: "Build your resume", body: "Start today." },
    ],
    caption: "Stuck in your job? #careers",
    title: "Careers",
  };

  it("gives the address its own line on a carousel's last slide and ends the caption with the full link", () => {
    const made = withLink("carousel", post, link);
    expect(made.slides[0]).toEqual(post.slides[0]);
    expect(made.slides[1]).toEqual({ heading: "Build your resume", body: "Start today.\nresumereadyhq.com" });
    expect(made.caption).toBe("Stuck in your job? #careers\n\nhttps://resumereadyhq.com");
    expect(made.title).toBe("Careers");
  });

  it("keeps a video's last scene as one run of words", () => {
    expect(withLink("video", post, link).slides[1]!.body).toBe("Start today. resumereadyhq.com");
  });

  it("uses the address alone when the last slide has no other words under its heading", () => {
    const made = withLink("carousel", { ...post, slides: [{ heading: "Go", body: "" }] }, link);
    expect(made.slides[0]!.body).toBe("resumereadyhq.com");
  });

  it("puts the address in place of a line that leaves no room for it", () => {
    const full = (max: number) => ({ ...post, slides: [{ heading: "Go", body: "a".repeat(max) }] });
    expect(withLink("carousel", full(BODY_MAX), link).slides[0]!.body).toBe("resumereadyhq.com");
    expect(withLink("video", full(SCENE_BODY_MAX), link).slides[0]!.body).toBe("resumereadyhq.com");
  });

  it("adds nothing where the address already is", () => {
    const already = {
      slides: [{ heading: "Go to ResumeReadyHQ.com", body: "Today." }],
      caption: "Try it at https://resumereadyhq.com #resume",
    };
    expect(withLink("carousel", already, link)).toEqual(already);
  });

  it("makes the link the whole caption when there is none", () => {
    expect(withLink("video", { ...post, caption: "  " }, link).caption).toBe(link);
  });

  it("keeps an address too long for the slide in the caption only", () => {
    const long = `https://example.com/${"p".repeat(200)}`;
    const made = withLink("video", post, long);
    expect(made.slides).toEqual(post.slides);
    expect(made.caption.endsWith(long)).toBe(true);
  });

  it("is not fooled by a different address that contains this one", () => {
    for (const other of ["https://notresumereadyhq.com", "resumereadyhq.com/pricing", "resumereadyhq.com.au", "me@resumereadyhq.com"]) {
      const made = withLink("carousel", { slides: [{ heading: "Go", body: "Now." }], caption: `See ${other}` }, link);
      expect(made.caption.endsWith(link)).toBe(true);
    }
  });

  it("matches the page after the site's name exactly", () => {
    const offer = "https://example.com/Offer";
    expect(withLink("video", { ...post, caption: "At Example.com/Offer." }, offer).caption).toBe("At Example.com/Offer.");
    expect(withLink("video", { ...post, caption: "At example.com/offer" }, offer).caption.endsWith(offer)).toBe(true);
  });
});
