// Validation for PATCH /nodes/{node}/config. moistureThreshold is soil moisture in percent
// (07 OD-23): the gateway compares it with its moisture reading and starts the pump below it.

const CONFIG_FIELDS = new Set(["moistureThreshold", "pumpDurationSec"]);
// Same limit as the gateway's PUMP_MAX_SEC, so a stored value is what the pump will do.
const PUMP_DURATION_MAX = 300;
const MOISTURE_MAX_PERCENT = 100;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Returns { value, errors }. value holds only the fields present in the body; null clears a value.
export function validateConfigPatch(body) {
  if (!isPlainObject(body)) {
    return { value: null, errors: [{ field: "body", message: "must be a JSON object" }] };
  }
  const errors = [];

  for (const key of Object.keys(body)) {
    if (!CONFIG_FIELDS.has(key)) errors.push({ field: key, message: "is not allowed" });
  }

  const value = {};
  const { moistureThreshold, pumpDurationSec } = body;

  if (moistureThreshold !== undefined) {
    if (
      moistureThreshold !== null &&
      !(Number.isFinite(moistureThreshold) && moistureThreshold >= 0 && moistureThreshold <= MOISTURE_MAX_PERCENT)
    ) {
      errors.push({
        field: "moistureThreshold",
        message: `must be a number from 0 to ${MOISTURE_MAX_PERCENT} (percent), or null`,
      });
    } else {
      value.moistureThreshold = moistureThreshold;
    }
  }

  if (pumpDurationSec !== undefined) {
    if (
      pumpDurationSec !== null &&
      !(Number.isInteger(pumpDurationSec) && pumpDurationSec >= 1 && pumpDurationSec <= PUMP_DURATION_MAX)
    ) {
      errors.push({
        field: "pumpDurationSec",
        message: `must be an integer from 1 to ${PUMP_DURATION_MAX}, or null`,
      });
    } else {
      value.pumpDurationSec = pumpDurationSec;
    }
  }

  if (errors.length === 0 && Object.keys(value).length === 0) {
    errors.push({ field: "body", message: "must contain moistureThreshold or pumpDurationSec" });
  }

  return { value: errors.length > 0 ? null : value, errors };
}
