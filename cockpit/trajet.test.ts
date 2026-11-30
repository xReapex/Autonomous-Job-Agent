import { describe, expect, test } from "bun:test";
import { communeOf, isAlwaysAcceptedCity, minutesOf } from "./trajet.ts";

describe("normalisation des lieux pour les trajets", () => {
  test("reconnaît les syntaxes France Travail et source classique", () => {
    expect(communeOf("92 - Neuilly-sur-Seine")).toBe("Neuilly-sur-Seine");
    expect(communeOf("Neuilly-sur-Seine - 92")).toBe("Neuilly-sur-Seine");
    expect(communeOf("77 - Gretz-Armainvilliers")).toBe("Gretz-Armainvilliers");
    expect(communeOf("Rambouillet (78) - Île-de-France")).toBe("Rambouillet");
  });

  test("ramène les arrondissements de Paris à la commune", () => {
    expect(communeOf("75 - Paris 13e Arrondissement")).toBe("Paris");
    expect(communeOf("Paris 4ème arrondissement, Île-de-France, France")).toBe("Paris");
    expect(isAlwaysAcceptedCity("75 - Paris")).toBe(true);
    expect(isAlwaysAcceptedCity("Paris et sa région")).toBe(false);
  });

  test("réutilise une durée canonique quelle que soit la syntaxe de la source", () => {
    const cache = { "Neuilly-sur-Seine": 81, Paris: 64 };
    expect(minutesOf("92 - Neuilly-sur-Seine", cache)).toBe(81);
    expect(minutesOf("Neuilly-sur-Seine - 92", cache)).toBe(81);
    expect(minutesOf("75 - Paris 13e Arrondissement", cache)).toBe(64);
    expect(minutesOf("Rambouillet (78) - Île-de-France", { Rambouillet: 159 })).toBe(159);
  });
});
