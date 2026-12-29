const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseQuery,
    buildAssistantReply,
    getStarterSuggestions,
    validateOutboundUrl
} = require('../src/js/assistant.js');

const SAMPLE_ORGS = [
    {
        name: 'Python Geo Lab',
        cat: 'Science',
        desc: 'Geospatial tools with 90h and 175h projects',
        tags: ['python', 'gis'],
        years: 2
    },
    {
        name: 'Rust Systems',
        cat: 'Infra',
        desc: 'Low level networking with 350h projects',
        tags: ['rust', 'linux'],
        years: 8
    },
    {
        name: 'Web JS Hub',
        cat: 'Web',
        desc: 'Frontend tooling with 90h projects',
        tags: ['javascript', 'python'],
        years: 4
    }
];

const mockExtract = (text) => {
    const lower = text.toLowerCase();
    return ['python', 'javascript', 'rust'].filter((lang) => lower.includes(lang));
};

test('parseQuery extracts intent, project size, and newcomer filter', () => {
    const parsed = parseQuery('Python newcomer-friendly 90h orgs', { extractSkillsFn: mockExtract });
    assert.equal(parsed.intent, 'orgs');
    assert.deepEqual(parsed.skills, ['python']);
    assert.equal(parsed.sizeHours, 90);
    assert.equal(parsed.newcomerOnly, true);
});

test('buildAssistantReply answers timeline queries with 2027 dates', () => {
    const reply = buildAssistantReply('When do 2027 applications close?', { orgs: SAMPLE_ORGS });
    assert.ok(Array.isArray(reply.bullets) && reply.bullets.length > 0);
    assert.ok(reply.bullets.some((line) => line.includes('Mar 30, 2027')));
});

test('buildAssistantReply filters orgs by language and size', () => {
    const reply = buildAssistantReply('python 90h projects', {
        orgs: SAMPLE_ORGS,
        extractSkillsFn: mockExtract
    });
    assert.ok(reply.cards.length >= 1);
    assert.equal(reply.cards[0].name, 'Python Geo Lab');
});

test('buildAssistantReply suggests unstarred orgs similar to watchlist', () => {
    const reply = buildAssistantReply('Suggest orgs similar to my watchlist', {
        orgs: SAMPLE_ORGS,
        bookmarkedNames: ['Python Geo Lab']
    });
    assert.ok(reply.cards.some((card) => card.name === 'Web JS Hub'));
    assert.ok(!reply.cards.some((card) => card.name === 'Python Geo Lab'));
});

test('getStarterSuggestions adapts when watchlist has items', () => {
    const withSaved = getStarterSuggestions(['Python Geo Lab']);
    assert.ok(withSaved[0].toLowerCase().includes('watchlist'));
});

test('validateOutboundUrl rejects javascript protocol and accepts https', () => {
    assert.equal(validateOutboundUrl('javascript:alert(1)'), '');
    assert.equal(validateOutboundUrl('https://summerofcode.withgoogle.com/'), 'https://summerofcode.withgoogle.com/');
});