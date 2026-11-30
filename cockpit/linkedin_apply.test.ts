import { describe, expect, test } from "bun:test";

const { linkedinJobId, canonicalLinkedinJobUrl, classifyLinkedinJobPage, classifyLinkedinGuestPage, hasLiveLinkedinCookie } = require("./linkedin_apply.cjs");

describe("LinkedIn application preflight", () => {
  test("canonicalizes slugged and bare job URLs", () => {
    expect(linkedinJobId("https://fr.linkedin.com/jobs/view/developpeur-php-at-acme-1000000001?trk=x")).toBe("1000000001");
    expect(canonicalLinkedinJobUrl("1000000001")).toBe("https://www.linkedin.com/jobs/view/1000000001/");
    expect(linkedinJobId("https://evil.test/jobs/view/1000000001")).toBe("");
  });

  test("recognizes authenticated Easy Apply", () => {
    expect(classifyLinkedinJobPage({
      url: "https://www.linkedin.com/jobs/view/1000000001/",
      title: "Développeur PHP | LinkedIn",
      text: "Description du poste",
      controls: [{ text: "Candidature simplifiée", href: "" }],
    })).toMatchObject({ status: "ready", mode: "easy_apply" });
  });

  test("returns the exact external application route", () => {
    expect(classifyLinkedinJobPage({
      url: "https://www.linkedin.com/jobs/view/1000000001/",
      title: "Développeur PHP | LinkedIn",
      text: "Description du poste",
      controls: [{ text: "Postuler", href: "https://jobs.acme.fr/jobs/42" }],
    })).toMatchObject({ status: "ready", mode: "external", applicationUrl: "https://jobs.acme.fr/jobs/42" });
  });

  test("fails closed when the persistent session is logged out", () => {
    expect(classifyLinkedinJobPage({
      url: "https://www.linkedin.com/authwall?sessionRedirect=x",
      title: "Sign Up | LinkedIn",
      text: "Already on LinkedIn? Sign in",
      controls: [],
    })).toMatchObject({ status: "login_required", mode: "none" });
  });

  test("checks authentication from the persistent cookie without opening a vacancy", () => {
    const future = Date.now() / 1000 + 3600;
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", domain: ".linkedin.com", expires: future }])).toBe(true);
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", domain: ".linkedin.com", expires: 1 }])).toBe(false);
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", domain: ".evil.test", expires: future }])).toBe(false);
  });

  test("guest endpoint distinguishes Easy Apply from an external route without inventing its URL", () => {
    expect(classifyLinkedinGuestPage('<button data-tracking-control-name="public_jobs_apply-link-simple_onsite">Postuler</button>'))
      .toMatchObject({ status: "login_required", mode: "easy_apply", applicationUrl: "" });
    expect(classifyLinkedinGuestPage('<button data-modal="apply"><icon data-svg-class-name="apply-button__offsite-apply-icon-svg"></icon></button>'))
      .toMatchObject({ status: "login_required", mode: "external", applicationUrl: "" });
  });

  test("guest endpoint can prove a closed job while logged out", () => {
    expect(classifyLinkedinGuestPage("Gone", 410)).toMatchObject({ status: "closed", mode: "none" });
    expect(classifyLinkedinGuestPage('<figure class="closed-job"><figcaption class="closed-job__flavor--closed"></figcaption></figure>'))
      .toMatchObject({ status: "closed", mode: "none" });
  });
});
