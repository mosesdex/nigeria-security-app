/**
 * risk.js — shared risk model for the Nigeria Security Platform alert channels.
 *
 * Input is a state's (or LGA's) last-12-month REPORTED fatalities from ACLED.
 * These are lower-bound figures, not a live or verified casualty count. The risk
 * label is a communication aid for a citizen deciding how much caution to take —
 * it is NOT a prediction and NOT an emergency signal.
 *
 * Bands (last-12-month reported fatalities), documented and reused across
 * USSD, SMS and (future) IVR so every channel says the same thing:
 *
 *   fatalities        level  label      meaning shown to user
 *   ----------        -----  -----      ---------------------
 *   0                   0    None       No fatalities reported in the window
 *   1   – 49            1    Low        Isolated reported incidents
 *   50  – 299           2    Elevated   Sustained reported violence
 *   300 – 999           3    High       Severe, ongoing reported violence
 *   1000+               4    Severe     Among the worst-affected in the country
 *
 * Thresholds are deliberately conservative and round; they can be re-tuned in one
 * place. They map onto Nigeria's reality where a handful of states (Borno,
 * Zamfara, Katsina...) dwarf the rest, so the top band is intentionally rare.
 */

const BANDS = [
  { min: 0,    max: 0,        level: 0, label: "None" },
  { min: 1,    max: 49,       level: 1, label: "Low" },
  { min: 50,   max: 299,      level: 2, label: "Elevated" },
  { min: 300,  max: 999,      level: 3, label: "High" },
  { min: 1000, max: Infinity, level: 4, label: "Severe" },
];

function riskFromFatalities(fatalities) {
  const n = Number.isFinite(Number(fatalities)) ? Math.max(0, Math.floor(Number(fatalities))) : 0;
  for (const b of BANDS) {
    if (n >= b.min && n <= b.max) return { level: b.level, label: b.label, fatalities: n };
  }
  return { level: 0, label: "None", fatalities: 0 };
}

function riskForState(stateObj) {
  const f = stateObj && stateObj.windows && stateObj.windows.last12
    ? stateObj.windows.last12.fatalities : 0;
  return riskFromFatalities(f);
}

module.exports = { BANDS, riskFromFatalities, riskForState };
