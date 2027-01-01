#!/usr/bin/env node
/* eslint-env node */

const fs = require('node:fs');
const path = require('node:path');
const ORGS = require('./orgs.js');

const ROOT_DIR = path.resolve(__dirname, '..');
const ORG_NAMES = new Set(ORGS.map((org) => org.name));
const errors = [];

function addError(filePath, fieldPath, message) {
  const fieldSuffix = fieldPath ? ':' + fieldPath : '';
  const errorPath = filePath + fieldSuffix;
  errors.push(`${errorPath} - ${message}`);
}

function loadJson(relativePath) {
  const absolutePath = path.join(ROOT_DIR, relativePath);

  let raw;
  try {
    raw = fs.readFileSync(absolutePath, 'utf8');
  } catch (error) {
    addError(relativePath, '', `could not read file (${error.message})`);
    // undefined means "no value to check". A parsed `null` is a value, and it
    // has to reach the object-type check rather than look like a read failure.
    return undefined;
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    addError(relativePath, '', `invalid JSON (${error.message})`);
    return undefined;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function isValidDateString(value) {
  return isNonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function isHttpUrl(value) {
  if (!isNonEmptyString(value)) return false;

  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isBareEmailAddress(value) {
  if (!isNonEmptyString(value)) return false;
  if (value.includes(' ')) return false;

  const atIndex = value.indexOf('@');
  const dotIndex = value.indexOf('.', atIndex + 1);
  return atIndex > 0 &&
    dotIndex > atIndex + 1 &&
    dotIndex < value.length - 1 &&
    !value.includes('@', atIndex + 1);
}

function isContactUrl(value) {
  if (typeof value !== 'string') return false;
  if (!value) return true;

  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:';
  } catch {
    return isBareEmailAddress(value);
  }
}

function expectPlainObject(filePath, fieldPath, value) {
  if (!isPlainObject(value)) {
    addError(filePath, fieldPath, 'expected an object');
    return false;
  }
  return true;
}

function expectArray(filePath, fieldPath, value) {
  if (!Array.isArray(value)) {
    addError(filePath, fieldPath, 'expected an array');
    return false;
  }
  return true;
}

function expectNonEmptyString(filePath, fieldPath, value) {
  if (!isNonEmptyString(value)) {
    addError(filePath, fieldPath, 'expected a non-empty string');
    return false;
  }
  return true;
}

function expectNonNegativeInteger(filePath, fieldPath, value) {
  if (!isNonNegativeInteger(value)) {
    addError(filePath, fieldPath, 'expected a non-negative integer');
    return false;
  }
  return true;
}

function expectDateString(filePath, fieldPath, value) {
  if (!isValidDateString(value)) {
    addError(filePath, fieldPath, 'expected a valid date string');
    return false;
  }
  return true;
}

function expectHttpUrl(filePath, fieldPath, value) {
  if (!isHttpUrl(value)) {
    addError(filePath, fieldPath, 'expected an http(s) URL');
    return false;
  }
  return true;
}

function expectOptionalHttpUrl(filePath, fieldPath, value) {
  // The generator writes "" when a URL is unavailable; that is valid data.
  if (value === '') return true;
  return expectHttpUrl(filePath, fieldPath, value);
}

function expectContactUrl(filePath, fieldPath, value) {
  if (!isContactUrl(value)) {
    addError(filePath, fieldPath, 'expected an http(s) URL, mailto URL, email address, or empty string');
    return false;
  }
  return true;
}

// Data keyed by organisation is looked up by exact name, so a renamed or removed
// org would otherwise leave an entry that nothing ever reads.
function validateOrgKeys(filePath, data) {
  Object.keys(data).forEach((key) => {
    if (key !== '_meta' && !ORG_NAMES.has(key)) {
      addError(filePath, key, 'unknown organisation, not a name in scripts/orgs.js');
    }
  });
}

function validateIssue(filePath, issue, index) {
  const basePath = `issues[${index}]`;
  if (!expectPlainObject(filePath, basePath, issue)) return;

  expectNonEmptyString(filePath, `${basePath}.org`, issue.org);
  expectNonEmptyString(filePath, `${basePath}.github`, issue.github);
  expectHttpUrl(filePath, `${basePath}.logo`, issue.logo);
  expectNonEmptyString(filePath, `${basePath}.title`, issue.title);
  expectHttpUrl(filePath, `${basePath}.url`, issue.url);
  expectNonEmptyString(filePath, `${basePath}.repo`, issue.repo);
  expectNonNegativeInteger(filePath, `${basePath}.comments`, issue.comments);
  expectDateString(filePath, `${basePath}.created_at`, issue.created_at);
  expectDateString(filePath, `${basePath}.updated_at`, issue.updated_at);

  if (issue.language !== null && typeof issue.language !== 'string') {
    addError(filePath, `${basePath}.language`, 'expected null or string');
  }

  if (expectArray(filePath, `${basePath}.labels`, issue.labels)) {
    issue.labels.forEach((label, labelIndex) => {
      expectNonEmptyString(filePath, `${basePath}.labels[${labelIndex}]`, label);
    });
  }
}

function validateIssuesJson() {
  const filePath = 'data/issues.json';
  const data = loadJson(filePath);
  if (!data || !expectPlainObject(filePath, '', data)) return;

  expectDateString(filePath, 'updated_at', data.updated_at);
  expectNonNegativeInteger(filePath, 'source_org_count', data.source_org_count);
  expectNonNegativeInteger(filePath, 'total_issues', data.total_issues);

  if (!expectArray(filePath, 'issues', data.issues)) return;

  if (data.total_issues !== data.issues.length) {
    addError(
      filePath,
      'total_issues',
      `expected ${data.issues.length} to match issues.length`
    );
  }

  data.issues.forEach((issue, index) => validateIssue(filePath, issue, index));
  return data;
}

function validateLastUpdatedJson() {
  const filePath = 'data/last-updated.json';
  const data = loadJson(filePath);
  if (!data || !expectPlainObject(filePath, '', data)) return;

  expectDateString(filePath, 'updatedAt', data.updatedAt);
}

function validateContact(filePath, contact, fieldPath) {
  if (!expectPlainObject(filePath, fieldPath, contact)) return;

  expectNonEmptyString(filePath, `${fieldPath}.type`, contact.type);
  expectContactUrl(filePath, `${fieldPath}.url`, contact.url);
  expectNonEmptyString(filePath, `${fieldPath}.label`, contact.label);
}

function validateMentor(filePath, mentor, fieldPath) {
  if (!expectPlainObject(filePath, fieldPath, mentor)) return;

  if (typeof mentor.name !== 'string') {
    addError(filePath, `${fieldPath}.name`, 'expected a string');
  }
  // Generated mentor data may omit GitHub details; empty strings are valid.
  if (typeof mentor.github !== 'string') {
    addError(filePath, `${fieldPath}.github`, 'expected a string');
  }
  if (typeof mentor.githubUrl !== 'string') {
    addError(filePath, `${fieldPath}.githubUrl`, 'expected a string');
  } else if (mentor.githubUrl && !isHttpUrl(mentor.githubUrl)) {
    addError(filePath, `${fieldPath}.githubUrl`, 'expected an http(s) URL or empty string');
  }
}

function validateMentorEntry(filePath, entry, orgName) {
  if (!expectPlainObject(filePath, orgName, entry)) return;

  expectNonEmptyString(filePath, `${orgName}.org`, entry.org);
  expectOptionalHttpUrl(filePath, `${orgName}.ideasUrl`, entry.ideasUrl);
  const hasChannels = expectArray(filePath, `${orgName}.channels`, entry.channels);
  const hasMentors = expectArray(filePath, `${orgName}.mentors`, entry.mentors);
  expectDateString(filePath, `${orgName}.lastFetched`, entry.lastFetched);

  if (typeof entry.tip !== 'string') {
    addError(filePath, `${orgName}.tip`, 'expected a string');
  }

  if (!['ok', 'no-contact-found', 'fetch-failed'].includes(entry.status)) {
    addError(filePath, `${orgName}.status`, 'expected ok, no-contact-found, or fetch-failed');
  }

  if (hasChannels) {
    entry.channels.forEach((contact, index) => {
      validateContact(filePath, contact, `${orgName}.channels[${index}]`);
    });
  }

  if (hasMentors) {
    entry.mentors.forEach((mentor, index) => {
      validateMentor(filePath, mentor, `${orgName}.mentors[${index}]`);
    });
  }

  if (entry.mailingLists !== undefined) {
    if (expectArray(filePath, `${orgName}.mailingLists`, entry.mailingLists)) {
      entry.mailingLists.forEach((contact, index) => {
        validateContact(filePath, contact, `${orgName}.mailingLists[${index}]`);
      });
    }
  }
}

function validateMentorsJson() {
  const filePath = 'data/mentors.json';
  const data = loadJson(filePath);
  if (!data || !expectPlainObject(filePath, '', data)) return;
  validateOrgKeys(filePath, data);
  
  Object.entries(data).forEach(([orgName, entry]) => {
    validateMentorEntry(filePath, entry, orgName);
  });
}

function validateUiSummaryJson(issuesData) {
  const filePath = 'data/ui-summary.json';
  const data = loadJson(filePath);
  if (!data || !expectPlainObject(filePath, '', data)) return;

  expectDateString(filePath, 'generatedAt', data.generatedAt);
  expectNonNegativeInteger(filePath, 'totalIssues', data.totalIssues);
  expectNonNegativeInteger(filePath, 'totalOrgs', data.totalOrgs);
  expectNonNegativeInteger(filePath, 'totalLabels', data.totalLabels);

  if (expectArray(filePath, 'topOrganizations', data.topOrganizations)) {
    data.topOrganizations.forEach((orgName, index) => {
      expectNonEmptyString(filePath, `topOrganizations[${index}]`, orgName);
    });
  }

  if (!issuesData || !Array.isArray(issuesData.issues)) return;

  const uniqueOrgs = new Set();
  const uniqueLabels = new Set();
  issuesData.issues.forEach((issue) => {
    if (issue.org) uniqueOrgs.add(issue.org);
    if (Array.isArray(issue.labels)) {
      issue.labels.forEach((label) => uniqueLabels.add(label));
    }
  });

  if (data.totalIssues !== issuesData.issues.length) {
    addError(filePath, 'totalIssues', `expected ${issuesData.issues.length} from issues.json`);
  }
  if (data.totalOrgs !== uniqueOrgs.size) {
    addError(filePath, 'totalOrgs', `expected ${uniqueOrgs.size} unique issue orgs`);
  }
  if (data.totalLabels !== uniqueLabels.size) {
    addError(filePath, 'totalLabels', `expected ${uniqueLabels.size} unique issue labels`);
  }
}

/**
 * --only=project-facts,projects limits the run to the datasets a caller is about
 * to write. The refresh workflow uses it so that pre-existing warnings in
 * hand-curated files cannot block a refresh that never touches them.
 */
const DATASETS = new Set(['project-facts', 'projects']);

function selected(args) {
  const flag = args.find((a) => a.startsWith('--only'));
  if (!flag) return null;
  const list = flag.includes('=') ? flag.split('=')[1] : args[args.indexOf(flag) + 1];
  const names = String(list || '').split(',').map((v) => v.trim()).filter(Boolean);
  if (!names.length) {
    throw new Error('--only needs at least one dataset name');
  }
  const unknown = names.filter((n) => !DATASETS.has(n));
  if (unknown.length) {
    throw new Error(`--only does not know ${unknown.join(', ')}; known: ${Array.from(DATASETS).join(', ')}`);
  }
  return new Set(names);
}

function validateProjectFactsJson() {
  const filePath = 'data/project-facts.json';
  // Absent means "not fetched yet", which is a valid state for a generated file.
  if (!fs.existsSync(path.join(ROOT_DIR, filePath))) return;
  const data = loadJson(filePath);
  // undefined means the file could not be read or parsed, and loadJson has
  // already reported it. Anything that parsed, including null, is checked.
  if (data === undefined) return;
  if (!isPlainObject(data)) {
    addError(filePath, '', 'expected an object keyed by organisation');
    return;
  }
  validateOrgKeys(filePath, data);

  Object.entries(data).forEach(([org, facts]) => {
    if (org === '_meta') return;
    if (!isPlainObject(facts)) {
      addError(filePath, org, 'expected an object');
      return;
    }
    if (facts.sizes !== undefined && !Array.isArray(facts.sizes)) {
      addError(filePath, `${org}.sizes`, 'expected an array');
    }
  });
}

function validateProjectsJson() {
  const filePath = 'data/projects-2026.json';
  if (!fs.existsSync(path.join(ROOT_DIR, filePath))) return;
  const data = loadJson(filePath);
  if (data === undefined) return;
  if (!isPlainObject(data)) {
    addError(filePath, '', 'expected an object keyed by organisation');
    return;
  }
  validateOrgKeys(filePath, data);

  Object.entries(data).forEach(([org, projects]) => {
    if (org === '_meta') return;
    if (!Array.isArray(projects)) {
      addError(filePath, org, 'expected an array of projects');
      return;
    }
    projects.forEach((project, i) => {
      if (!isPlainObject(project)) {
        addError(filePath, `${org}[${i}]`, 'expected an object');
        return;
      }
      if (!isNonEmptyString(project.title)) {
        addError(filePath, `${org}[${i}].title`, 'expected a string');
      }
      if (project.hours !== null && project.hours !== undefined && typeof project.hours !== 'number') {
        addError(filePath, `${org}[${i}].hours`, 'expected a number or null');
      }
    });
  });
}

function main() {
  let only;
  try {
    only = selected(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const want = (name) => !only || only.has(name);

  if (want('project-facts')) validateProjectFactsJson();
  if (want('projects')) validateProjectsJson();
  if (only) {
    if (errors.length > 0) {
      console.error('Generated data validation failed:\n');
      errors.forEach((error) => console.error(`- ${error}`));
      process.exit(1);
    }
    console.log('Generated data validation passed for ' + Array.from(only).join(', '));
    return;
  }

  const issuesData = validateIssuesJson();
  validateLastUpdatedJson();
  validateMentorsJson();
  validateUiSummaryJson(issuesData);

  if (errors.length > 0) {
    console.error('Generated data validation failed:\n');
    errors.forEach((error) => console.error(`- ${error}`));
    process.exit(1);
  }

  console.log('Generated data validation passed.');
}

main();
