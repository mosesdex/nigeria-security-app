/**
 * Shared canonical schema for the Nigeria Security Platform.
 * Used by the reporting API (Phase 4), the SMS service (Phase 3), and referenced
 * by the dashboard (Phase 1) and PWA (Phase 2) so every layer speaks one language.
 *
 * SAFETY-BY-DESIGN — encoded here, not left to convention:
 *  - There is deliberately NO perpetrator-ethnicity / religion field. Ever.
 *    (Security forces have profiled and attacked Fulani communities; a citizen
 *    report must never become an input to that. See research report §5.)
 *  - Actor is a fixed enum of neutral categories, never free-text identity.
 *  - No individual names are accepted in structured fields; free-text is minimised
 *    and passes moderation before any public display.
 *  - Reporter identity is optional and, when absent, never fabricated.
 */

const NIGERIA_STATES = [
  "Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno",
  "Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","Federal Capital Territory",
  "Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos",
  "Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto",
  "Taraba","Yobe","Zamfara",
];

const ZONES = {
  "North West": ["Jigawa","Kaduna","Kano","Katsina","Kebbi","Sokoto","Zamfara"],
  "North East": ["Adamawa","Bauchi","Borno","Gombe","Taraba","Yobe"],
  "North Central": ["Benue","Kogi","Kwara","Nasarawa","Niger","Plateau","Federal Capital Territory"],
  "South West": ["Ekiti","Lagos","Ogun","Ondo","Osun","Oyo"],
  "South East": ["Abia","Anambra","Ebonyi","Enugu","Imo"],
  "South South": ["Akwa Ibom","Bayelsa","Cross River","Delta","Edo","Rivers"],
};

// Neutral incident categories — NOT actor identities.
const INCIDENT_TYPES = [
  "armed_attack",
  "kidnapping",
  "banditry_raid",
  "communal_clash",
  "ied_or_explosion",
  "armed_robbery",
  "roadblock_or_ambush",
  "sit_at_home_enforcement",
  "security_operation",
  "other",
];

// Fixed, neutral actor categories. No ethnicity, religion, or personal names.
const ACTOR_CATEGORIES = [
  "unknown_gunmen",
  "armed_group",
  "kidnap_gang",
  "state_security_forces",
  "vigilante_or_local_guard",
  "protesters",
  "not_applicable",
];

const SEVERITY = ["info", "caution", "danger", "critical"];

const VERIFICATION_STATUS = [
  "unverified",       // single citizen report, not corroborated — shown visually distinct
  "corroborated",     // >=2 independent reports or a matching data-source event
  "verified",         // human moderator confirmed against a named source
  "disputed",         // conflicting reports
  "rejected",         // moderation removed it (spam / unsafe / unverifiable)
];

/**
 * Validate & sanitise a community report before it enters the moderation queue.
 * Returns { ok, value?, errors? }. Strips anything not in the schema — including
 * any attempt to smuggle an ethnicity/name field through.
 */
function validateReport(input) {
  const errors = [];
  const v = {};

  if (!NIGERIA_STATES.includes(input.state)) errors.push("state must be a valid Nigerian state");
  else v.state = input.state;

  if (input.lga && typeof input.lga === "string") v.lga = String(input.lga).slice(0, 80);

  if (!INCIDENT_TYPES.includes(input.incident_type)) errors.push("incident_type invalid");
  else v.incident_type = input.incident_type;

  v.actor_category = ACTOR_CATEGORIES.includes(input.actor_category)
    ? input.actor_category : "unknown_gunmen";

  v.severity = SEVERITY.includes(input.severity) ? input.severity : "caution";

  // Free text: capped, and never a place for names/identities. Moderator reviews.
  if (input.description && typeof input.description === "string") {
    v.description = input.description.trim().slice(0, 500);
  } else {
    v.description = "";
  }

  // Optional approximate time; default to server receipt time downstream.
  if (input.occurred_at && !isNaN(Date.parse(input.occurred_at))) {
    v.occurred_at = new Date(input.occurred_at).toISOString();
  }

  // Reporter contact is OPTIONAL and stored separately/minimised in a real deployment.
  // We accept only a coarse channel tag here, never PII in the public record.
  if (["app", "sms", "ussd", "web", "partner"].includes(input.channel)) v.channel = input.channel;
  else v.channel = "app";

  v.verification_status = "unverified";

  // Explicitly reject smuggled sensitive fields.
  const forbidden = ["ethnicity", "tribe", "religion", "name", "suspect_name", "victim_name"];
  for (const f of forbidden) {
    if (f in input) errors.push(`field '${f}' is not permitted by policy and was rejected`);
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: v };
}

function zoneForState(state) {
  for (const [zone, states] of Object.entries(ZONES)) {
    if (states.includes(state)) return zone;
  }
  return "Unknown";
}

const schema = {
  NIGERIA_STATES, ZONES, INCIDENT_TYPES, ACTOR_CATEGORIES,
  SEVERITY, VERIFICATION_STATUS, validateReport, zoneForState,
};

if (typeof module !== "undefined" && module.exports) module.exports = schema;
if (typeof window !== "undefined") window.NGSchema = schema;
