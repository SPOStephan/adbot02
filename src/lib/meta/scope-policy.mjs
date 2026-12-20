export const META_AUTOMATIC_SCOPES = ["public_profile"];

/**
 * Read-only scopes Adbot uses when granted but never requires: older
 * connections without them keep working, new ones may include them.
 * pages_read_user_content: read comments on the Page posts behind ads.
 */
export const META_OPTIONAL_SCOPES = ["pages_read_user_content"];

export const META_SYSTEM_USER_COMPATIBILITY_SCOPES = [
  "business_management",
  "pages_manage_ads",
  "pages_manage_metadata",
];

/**
 * @typedef {object} MetaScopeClassification
 * @property {string[]} missingScopes
 * @property {string[]} compatibleSystemUserScopes
 * @property {string[]} unexpectedScopes
 * @property {string[]} grantedOptionalScopes
 */

/**
 * Classifies the scopes returned by Meta without widening Adbot's functional
 * permission contract.
 *
 * @param {readonly string[]} grantedScopes
 * @param {readonly string[]} requiredScopes
 * @param {readonly string[]} [optionalScopes]
 * @returns {MetaScopeClassification}
 */
export function classifyMetaGrantedScopes(grantedScopes, requiredScopes, optionalScopes = META_OPTIONAL_SCOPES) {
  const granted = new Set(grantedScopes);
  const required = new Set(requiredScopes);
  const optional = new Set(optionalScopes);
  const automatic = new Set(META_AUTOMATIC_SCOPES);
  const systemUserCompatibility = new Set(
    META_SYSTEM_USER_COMPATIBILITY_SCOPES,
  );

  return {
    grantedOptionalScopes: optionalScopes.filter((scope) => granted.has(scope)),
    missingScopes: requiredScopes.filter((scope) => !granted.has(scope)),
    compatibleSystemUserScopes: grantedScopes.filter((scope) =>
      systemUserCompatibility.has(scope),
    ),
    unexpectedScopes: grantedScopes.filter(
      (scope) =>
        !required.has(scope) &&
        !optional.has(scope) &&
        !automatic.has(scope) &&
        !systemUserCompatibility.has(scope),
    ),
  };
}
