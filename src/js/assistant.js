// src/js/assistant.js

/* global ORGS, extractSkills, normalizeSkill, getRecommendations, sanitizeHrefUrl */

const TIMELINE_EVENTS_2027 = [
    'Jan 18, 2027: Mentoring organization applications open',
    'Feb 2, 2027: Organization applications close',
    'Feb 18, 2027: Accepted organizations announced',
    'Mar 15, 2027: Contributor applications open',
    'Mar 30, 2027: Contributor applications close',
    'Apr 29, 2027: Accepted contributor projects announced',
    'May 24, 2027: Coding begins',
    'Jul 5 to Jul 9, 2027: Midterm evaluations',
    'Aug 23, 2027: Final submissions due'
];

const FALLBACK_STARTER_CHIPS = [
    'Python newcomer-friendly orgs',
    'Small 90h projects in JavaScript',
    'When do 2027 applications close?',
    'How do I write a strong proposal?'
];

function validateOutboundUrl(url) {
    if (!url || typeof url !== 'string') return '';
    if (typeof sanitizeHrefUrl === 'function') {
        const cleaned = sanitizeHrefUrl(url);
        return cleaned && cleaned !== '#' ? cleaned : '';
    }
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return parsed.href;
        }
    } catch (_err) {
        return '';
    }
    return '';
}

function getOrgTags(org) {
    const raw = org.tags || org.technologies || org.languages || [];
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => String(item).toLowerCase().trim()).filter(Boolean);
}

function getOrgYearsCount(org) {
    if (typeof org.years === 'number') return org.years;
    if (Array.isArray(org.years)) return org.years.length;
    if (typeof org.yearsInGsoc === 'number') return org.yearsInGsoc;
    return 0;
}

function orgMatchesProjectSize(org, sizeHours) {
    if (!sizeHours) return true;
    const serialized = JSON.stringify(
        org.projectSizes || org.sizes || org.project_sizes || org.desc || ''
    ).toLowerCase();
    return serialized.includes(String(sizeHours));
}

function findDirectOrgMatch(text, orgs) {
    const normalized = text.toLowerCase().trim();
    if (normalized.length < 3 || !Array.isArray(orgs)) return null;

    return orgs.find((org) => {
        const name = String(org.name || '').toLowerCase();
        return name.length >= 3 && normalized.includes(name);
    }) || null;
}

function getStarterSuggestions(bookmarkedNames = []) {
    if (Array.isArray(bookmarkedNames) && bookmarkedNames.length > 0) {
        return [
            'Suggest orgs similar to my watchlist',
            'Small 90h projects in Python',
            'When do 2027 applications close?',
            'How do I contact mentors?'
        ];
    }
    return FALLBACK_STARTER_CHIPS.slice();
}

function parseQuery(rawText, options = {}) {
    const text = String(rawText || '').trim();
    const lower = text.toLowerCase();
    const extractFn = options.extractSkillsFn
        || (typeof extractSkills === 'function' ? extractSkills : null);
    const normalizeFn = options.normalizeSkillFn
        || (typeof normalizeSkill === 'function' ? normalizeSkill : (s) => s.toLowerCase());

    const skills = extractFn ? extractFn(text).map((s) => normalizeFn(String(s))) : [];

    let sizeHours = null;
    if (/\b(90h?|small)\b/.test(lower)) sizeHours = 90;
    else if (/\b(175h?|medium)\b/.test(lower)) sizeHours = 175;
    else if (/\b(350h?|large)\b/.test(lower)) sizeHours = 350;

    const newcomerOnly = /\b(newcomer|new org|beginner|low competition|less competitive)\b/.test(lower);
    const veteranOnly = /\b(veteran|established|experienced)\b/.test(lower);

    let intent = 'orgs';
    if (/\b(watchlist|bookmarked|starred|saved|similar to my)\b/.test(lower)) {
        intent = 'watchlist';
    } else if (/\b(deadline|timeline|date|schedule|when|close|open)\b/.test(lower)) {
        intent = 'timeline';
    } else if (/\b(stipend|pay|paid|money|payoneer|eligible|eligibility|student|university)\b/.test(lower)) {
        intent = 'stipend';
    } else if (/\b(proposal|draft|milestone|buffer|template)\b/.test(lower)) {
        intent = 'proposal';
    } else if (/\b(mentor|discord|slack|zulip|matrix|irc|mailing list|contact|outreach)\b/.test(lower)) {
        intent = 'mentors';
    } else if (/\b(good first issue|issues|first issue|bug|pr|pull request)\b/.test(lower)) {
        intent = 'issues';
    }

    return {
        raw: text,
        lower,
        intent,
        skills,
        sizeHours,
        newcomerOnly,
        veteranOnly
    };
}

function scoreOrgsLocally(orgs, skills, query) {
    const skillSet = new Set(skills.map((s) => s.toLowerCase()));
    const tokens = query.lower
        .split(/[^a-z0-9+#.]+/)
        .filter((token) => token.length >= 3);

    return orgs
        .map((org) => {
            const tags = getOrgTags(org);
            const haystack = `${org.name || ''} ${org.cat || ''} ${org.desc || ''} ${tags.join(' ')}`.toLowerCase();
            let score = 0;
            const reasons = [];

            skillSet.forEach((skill) => {
                if (tags.includes(skill) || haystack.includes(skill)) {
                    score += 3;
                    reasons.push(`Matches ${skill}`);
                }
            });

            if (skillSet.size === 0 && tokens.length > 0) {
                tokens.forEach((token) => {
                    if (haystack.includes(token)) score += 1;
                });
            }

            const years = getOrgYearsCount(org);
            if (query.newcomerOnly && years > 0 && years <= 2) {
                score += 2;
                reasons.push('Newer GSoC organization');
            }
            if (query.veteranOnly && years >= 5) {
                score += 2;
                reasons.push(`${years} years in GSoC`);
            }

            return { org, score, matchReasons: reasons.slice(0, 2) };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score);
}

function formatOrgCard(org, reasons = []) {
    return {
        type: 'org',
        name: String(org.name || ''),
        cat: String(org.cat || 'Other'),
        desc: String(org.desc || ''),
        tags: getOrgTags(org).slice(0, 3),
        reason: reasons[0] || ''
    };
}

function buildWatchlistReply(orgs, bookmarkedNames, recommenderFn) {
    if (!bookmarkedNames.length) {
        return {
            text: 'Your watchlist is empty right now. Star at least one organization card so I can suggest similar matches.',
            cards: [],
            suggestions: getStarterSuggestions([])
        };
    }

    const bookmarkedSet = new Set(bookmarkedNames);
    const savedOrgs = orgs.filter((o) => bookmarkedSet.has(o.name));
    const collectedTags = [];
    savedOrgs.forEach((org) => {
        getOrgTags(org).forEach((tag) => collectedTags.push(tag));
    });

    const uniqueSkills = Array.from(new Set(collectedTags));
    let candidates = [];

    if (typeof recommenderFn === 'function' && uniqueSkills.length > 0) {
        candidates = recommenderFn(uniqueSkills, null, Infinity)
            .filter((rec) => rec.org && !bookmarkedSet.has(rec.org.name))
            .slice(0, 4)
            .map((rec) => formatOrgCard(rec.org, rec.matchReasons || []));
    } else {
        const query = parseQuery(uniqueSkills.join(' '));
        candidates = scoreOrgsLocally(orgs, uniqueSkills, query)
            .filter((entry) => !bookmarkedSet.has(entry.org.name))
            .slice(0, 4)
            .map((entry) => formatOrgCard(entry.org, entry.matchReasons));
    }

    if (!candidates.length) {
        return {
            text: 'I could not find similar unstarred organizations yet. Try searching by a specific language or domain.',
            cards: [],
            suggestions: FALLBACK_STARTER_CHIPS.slice()
        };
    }

    return {
        text: `Based on the tech stack in your watchlist (${bookmarkedNames.slice(0, 2).join(', ')}), here are similar organizations to consider:`,
        cards: candidates,
        suggestions: [
            `Mentor channel for ${candidates[0].name}`,
            'How do I write a strong proposal?',
            'Find good first issues'
        ]
    };
}

function buildAssistantReply(rawText, context = {}) {
    const orgs = Array.isArray(context.orgs)
        ? context.orgs
        : (typeof ORGS !== 'undefined' && Array.isArray(ORGS) ? ORGS : []);
    const bookmarkedNames = Array.isArray(context.bookmarkedNames) ? context.bookmarkedNames : [];
    const recommenderFn = context.getRecommendationsFn
        || (typeof getRecommendations === 'function' ? getRecommendations : null);

    const query = parseQuery(rawText, context);

    if (!query.raw) {
        return {
            text: 'Ask about languages, project sizes (90h, 175h, 350h), timelines, proposals, or your watchlist.',
            cards: [],
            suggestions: getStarterSuggestions(bookmarkedNames)
        };
    }

    if (query.intent === 'watchlist') {
        return buildWatchlistReply(orgs, bookmarkedNames, recommenderFn);
    }

    if (query.intent === 'timeline') {
        return {
            text: 'Key 2027 GSoC schedule dates indexed on FindMyGSoC:',
            bullets: TIMELINE_EVENTS_2027.slice(0, 6),
            cards: [],
            suggestions: [
                'How do I write a strong proposal?',
                'How do stipends and eligibility work?',
                'Python newcomer-friendly orgs'
            ]
        };
    }

    if (query.intent === 'stipend') {
        return {
            text: 'GSoC is open to anyone 18+ who is a newcomer or beginner to open source (no university enrollment required since 2022). Stipends depend on project size (90h, 175h, or 350h) and Google Purchasing Power Parity adjustments, paid 45% after passing midterm and 55% after final evaluation via Payoneer.',
            cards: [],
            suggestions: [
                'Small 90h projects in Python',
                'When do 2027 applications close?',
                'How do I write a strong proposal?'
            ]
        };
    }

    if (query.intent === 'proposal') {
        return {
            text: 'Strong proposals focus on 1 to 2 organizations rather than spreading thin. Open any organization modal and click Open Proposal Builder to draft locally in Markdown with these four sections:',
            bullets: [
                'Problem Scope: clear summary of the issue and expected impact',
                'Technical Approach: architecture, libraries, and edge cases',
                'Weekly Milestones: concrete deliverables plus 1 to 2 buffer weeks',
                'Proof of Setup: links to 1 to 3 reviewed PRs or discussions in that org'
            ],
            cards: [],
            suggestions: [
                'How do I contact mentors?',
                'When do 2027 applications close?',
                'Suggest orgs similar to my watchlist'
            ]
        };
    }

    const directOrg = findDirectOrgMatch(query.raw, orgs);

    if (query.intent === 'mentors') {
        if (directOrg) {
            return {
                text: `Open ${directOrg.name} below to check its ideas page and community channels, or press M on the main page to search the Mentors directory.`,
                cards: [formatOrgCard(directOrg, ['Direct organization match'])],
                suggestions: [
                    'How do I write a strong proposal?',
                    'Find good first issues',
                    'Suggest orgs similar to my watchlist'
                ]
            };
        }
        return {
            text: 'Introduce yourself in the organization public channel (Discord, Zulip, Matrix, Slack, or mailing list) with your tech stack and the specific issue or idea you are exploring. Use the Mentors section (shortcut M) to filter channels.',
            cards: [],
            suggestions: [
                'Find good first issues',
                'How do I write a strong proposal?',
                'Python newcomer-friendly orgs'
            ]
        };
    }

    if (query.intent === 'issues') {
        const matchedOrgs = query.skills.length
            ? scoreOrgsLocally(orgs, query.skills, query).slice(0, 3).map((e) => formatOrgCard(e.org, e.matchReasons))
            : [];
        return {
            text: 'Check the Good First Issues section on this page for pre-fetched unassigned issues updated every 24 hours. Always comment on an issue before writing code and keep pull requests small and focused.',
            cards: matchedOrgs,
            suggestions: [
                'How do I contact mentors?',
                'How do I write a strong proposal?',
                'Small 90h projects in JavaScript'
            ]
        };
    }

    if (directOrg) {
        return {
            text: `Here is ${directOrg.name}. Select View to inspect its participation history, technologies, mentor channels, and Proposal Builder.`,
            cards: [formatOrgCard(directOrg, ['Direct organization match'])],
            suggestions: [
                `Mentor channel for ${directOrg.name}`,
                'How do I write a strong proposal?',
                'When do 2027 applications close?'
            ]
        };
    }

    let ranked = [];

    if (typeof recommenderFn === 'function' && query.skills.length > 0 && orgs.length > 0) {
        ranked = recommenderFn(query.skills, null, Infinity)
            .filter((rec) => rec.org)
            .map((rec) => ({
                org: rec.org,
                score: rec.score || 1,
                matchReasons: rec.matchReasons || []
            }));
    } else {
        ranked = scoreOrgsLocally(orgs, query.skills, query);
    }

    const filtered = ranked
        .filter((entry) => orgMatchesProjectSize(entry.org, query.sizeHours))
        .filter((entry) => {
            const years = getOrgYearsCount(entry.org);
            if (query.newcomerOnly) return years === 0 || years <= 3;
            if (query.veteranOnly) return years >= 5;
            return true;
        })
        .slice(0, 4);

    if (!filtered.length) {
        return {
            text: 'No organizations matched all of those filters together. Try asking for one language at a time or removing the project size constraint.',
            cards: [],
            suggestions: getStarterSuggestions(bookmarkedNames)
        };
    }

    const cards = filtered.map((entry) => formatOrgCard(entry.org, entry.matchReasons));
    return {
        text: `Found ${cards.length} matching organizations for "${query.raw}":`,
        cards,
        suggestions: [
            `Mentor channel for ${cards[0].name}`,
            'Find good first issues',
            bookmarkedNames.length ? 'Suggest orgs similar to my watchlist' : 'How do I write a strong proposal?'
        ]
    };
}

if (typeof globalThis !== 'undefined') {
    globalThis.parseAssistantQuery = parseQuery;
    globalThis.buildAssistantReply = buildAssistantReply;
    globalThis.getAssistantStarterSuggestions = getStarterSuggestions;
    globalThis.validateAssistantUrl = validateOutboundUrl;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseQuery,
        buildAssistantReply,
        getStarterSuggestions,
        validateOutboundUrl
    };
}