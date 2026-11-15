import { existsSync, readFileSync } from 'node:fs';
import { AutopilotError } from './errors.mjs';

/**
 * Recursively validates that a JSON schema complies with strict Structured Outputs rules:
 * - Every object schema must have "additionalProperties": false
 * - Every property defined in an object's "properties" must be listed in "required"
 * - Every element in "required" must exist in "properties"
 * - Array schemas must define a valid "items" schema
 * - Nested objects (including within arrays) must also satisfy these rules
 * - Disallowed/ambiguous constructs (such as patternProperties) are rejected
 */
export function validateStructuredOutputSchema(schema, path = '$') {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA', `Schema at ${path} must be a JSON object.`, { path });
  }

  // Disallowed constructs in strict Structured Outputs
  if ('patternProperties' in schema) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA', `Disallowed patternProperties at ${path}.`, { path });
  }

  // Object validation
  const isObject = schema.type === 'object' || ('properties' in schema);
  if (isObject) {
    if (schema.additionalProperties !== false) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
        `Object schema at ${path} must have "additionalProperties": false.`,
        { path }
      );
    }

    if (schema.properties) {
      if (typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
          `Properties at ${path} must be an object.`,
          { path }
        );
      }

      if (!Array.isArray(schema.required)) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
          `Object schema at ${path} with properties must define a "required" array.`,
          { path }
        );
      }

      const definedKeys = Object.keys(schema.properties);
      for (const prop of definedKeys) {
        if (!schema.required.includes(prop)) {
          throw new AutopilotError(
            'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
            `Property "${prop}" at ${path}.properties.${prop} is defined but missing from "required".`,
            { path: `${path}.properties.${prop}`, property: prop }
          );
        }
        validateStructuredOutputSchema(schema.properties[prop], `${path}.properties.${prop}`);
      }

      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties, req)) {
          throw new AutopilotError(
            'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
            `Required property "${req}" at ${path} is not defined in "properties".`,
            { path, property: req }
          );
        }
      }
    }
  }

  // Array validation
  if (schema.type === 'array') {
    if (!schema.items || typeof schema.items !== 'object' || Array.isArray(schema.items)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
        `Array schema at ${path} must define an "items" object schema.`,
        { path }
      );
    }
    validateStructuredOutputSchema(schema.items, `${path}.items`);
  }

  // anyOf / oneOf / allOf
  for (const combiner of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(schema[combiner])) {
      schema[combiner].forEach((subSchema, idx) => {
        validateStructuredOutputSchema(subSchema, `${path}.${combiner}[${idx}]`);
      });
    }
  }

  // definitions / $defs
  for (const defsKey of ['$defs', 'definitions']) {
    if (schema[defsKey] && typeof schema[defsKey] === 'object' && !Array.isArray(schema[defsKey])) {
      for (const [defName, defSchema] of Object.entries(schema[defsKey])) {
        validateStructuredOutputSchema(defSchema, `${path}.${defsKey}.${defName}`);
      }
    }
  }

  return true;
}

/**
 * Loads a JSON schema from disk and validates it.
 */
export function validateSchemaFile(filePath) {
  if (!existsSync(filePath)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
      `Schema file does not exist: ${filePath}`,
      { path: filePath }
    );
  }

  let parsed;
  try {
    const content = readFileSync(filePath, 'utf8');
    parsed = JSON.parse(content);
  } catch (err) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA',
      `Schema file contains invalid JSON: ${err.message}`,
      { path: filePath, error: err.message }
    );
  }

  validateStructuredOutputSchema(parsed, '$');
  return true;
}
