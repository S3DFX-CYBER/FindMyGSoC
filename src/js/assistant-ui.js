// src/js/assistant-ui.js

/* global buildAssistantReply, getAssistantStarterSuggestions, openModal, toggleBookmark, toggleCompare */

(function initAssistantWidget() {
    const FOCUSABLE_SELECTOR = [
        'button:not([disabled])',
        'input:not([disabled])',
        'textarea:not([disabled])',
        'a[href]',
        '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    function getBookmarkedNames() {
        if (globalThis.bookmarkedSet && typeof globalThis.bookmarkedSet[Symbol.iterator] === 'function') {
            return Array.from(globalThis.bookmarkedSet);
        }
        return [];
    }

    function createIcon(name, extraClass = '') {
        const span = document.createElement('span');
        span.className = `material-symbols-outlined ${extraClass}`.trim();
        span.setAttribute('aria-hidden', 'true');
        span.textContent = name;
        return span;
    }

    function buildOrgCardElement(card) {
        const article = document.createElement('article');
        article.className = 'assistant-org-card';

        const header = document.createElement('div');
        header.className = 'assistant-org-card-head';

        const title = document.createElement('h4');
        title.className = 'assistant-org-title';
        title.textContent = card.name;

        const badge = document.createElement('span');
        badge.className = 'assistant-org-cat';
        badge.textContent = card.cat.toUpperCase();

        header.appendChild(title);
        header.appendChild(badge);
        article.appendChild(header);

        if (card.reason) {
            const reason = document.createElement('p');
            reason.className = 'assistant-org-reason';
            reason.textContent = card.reason;
            article.appendChild(reason);
        }

        if (card.tags && card.tags.length > 0) {
            const tagRow = document.createElement('div');
            tagRow.className = 'assistant-org-tags';
            card.tags.forEach((tag) => {
                const pill = document.createElement('span');
                pill.className = 'assistant-org-tag';
                pill.textContent = tag;
                tagRow.appendChild(pill);
            });
            article.appendChild(tagRow);
        }

        const actions = document.createElement('div');
        actions.className = 'assistant-org-actions';

        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.className = 'assistant-card-btn assistant-card-btn-primary';
        viewBtn.textContent = 'View';
        viewBtn.setAttribute('aria-label', `Open details for ${card.name}`);
        viewBtn.addEventListener('click', () => {
            if (typeof openModal === 'function') {
                openModal(card.name);
            }
        });

        const isBookmarked = (globalThis.bookmarkedSet || new Set()).has(card.name);
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = `assistant-card-btn${isBookmarked ? ' is-active' : ''}`;
        saveBtn.setAttribute('aria-pressed', String(isBookmarked));
        saveBtn.setAttribute('aria-label', `${isBookmarked ? 'Remove' : 'Add'} ${card.name} bookmark`);
        saveBtn.appendChild(createIcon('star', 'assistant-icon-sm'));
        saveBtn.appendChild(document.createTextNode(isBookmarked ? 'Saved' : 'Save'));
        saveBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (typeof toggleBookmark === 'function') {
                toggleBookmark(event, card.name);
                const nowSaved = (globalThis.bookmarkedSet || new Set()).has(card.name);
                saveBtn.classList.toggle('is-active', nowSaved);
                saveBtn.setAttribute('aria-pressed', String(nowSaved));
                saveBtn.lastChild.textContent = nowSaved ? 'Saved' : 'Save';
            }
        });

        const isComparing = (globalThis.compareList || []).includes(card.name);
        const compareBtn = document.createElement('button');
        compareBtn.type = 'button';
        compareBtn.className = `assistant-card-btn${isComparing ? ' is-active' : ''}`;
        compareBtn.setAttribute('aria-pressed', String(isComparing));
        compareBtn.setAttribute('aria-label', `Compare ${card.name}`);
        compareBtn.appendChild(createIcon('compare_arrows', 'assistant-icon-sm'));
        compareBtn.appendChild(document.createTextNode(isComparing ? 'Comparing' : 'Compare'));
        compareBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (typeof toggleCompare === 'function') {
                toggleCompare(event, card.name);
                document.dispatchEvent(new CustomEvent('compareListChanged'));
                const nowComparing = (globalThis.compareList || []).includes(card.name);
                compareBtn.classList.toggle('is-active', nowComparing);
                compareBtn.setAttribute('aria-pressed', String(nowComparing));
                compareBtn.lastChild.textContent = nowComparing ? 'Comparing' : 'Compare';
            }
        });

        actions.appendChild(viewBtn);
        actions.appendChild(saveBtn);
        actions.appendChild(compareBtn);
        article.appendChild(actions);

        return article;
    }

    function mountAssistant() {
        if (document.getElementById('assistant-launcher')) return;
        if (typeof buildAssistantReply !== 'function') return;

        let isOpen = false;
        let lastFocused = null;

        const launcher = document.createElement('button');
        launcher.id = 'assistant-launcher';
        launcher.type = 'button';
        launcher.className = 'assistant-launcher';
        launcher.setAttribute('aria-label', 'Open GSoC AI Assistant');
        launcher.setAttribute('aria-expanded', 'false');
        launcher.setAttribute('aria-controls', 'assistant-panel');
        launcher.appendChild(createIcon('auto_awesome', 'assistant-launcher-icon'));
        const launcherLabel = document.createElement('span');
        launcherLabel.className = 'assistant-launcher-text';
        launcherLabel.textContent = 'Ask Assistant';
        launcher.appendChild(launcherLabel);

        const panel = document.createElement('section');
        panel.id = 'assistant-panel';
        panel.className = 'assistant-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-labelledby', 'assistant-title');
        panel.hidden = true;

        const header = document.createElement('div');
        header.className = 'assistant-header';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'assistant-title-wrap';
        titleWrap.appendChild(createIcon('auto_awesome', 'assistant-header-icon'));

        const heading = document.createElement('h3');
        heading.id = 'assistant-title';
        heading.className = 'assistant-title';
        heading.textContent = 'GSoC Assistant';
        titleWrap.appendChild(heading);

        const headerControls = document.createElement('div');
        headerControls.className = 'assistant-header-controls';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'assistant-icon-btn';
        resetBtn.setAttribute('aria-label', 'Reset conversation');
        resetBtn.title = 'Reset conversation';
        resetBtn.appendChild(createIcon('refresh'));

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'assistant-icon-btn';
        closeBtn.setAttribute('aria-label', 'Close GSoC Assistant');
        closeBtn.title = 'Close';
        closeBtn.appendChild(createIcon('close'));

        headerControls.appendChild(resetBtn);
        headerControls.appendChild(closeBtn);
        header.appendChild(titleWrap);
        header.appendChild(headerControls);

        const messages = document.createElement('div');
        messages.className = 'assistant-messages';
        messages.setAttribute('role', 'log');
        messages.setAttribute('aria-live', 'polite');

        const chipBar = document.createElement('div');
        chipBar.className = 'assistant-chip-bar';
        chipBar.setAttribute('aria-label', 'Suggested prompts');

        const form = document.createElement('form');
        form.className = 'assistant-form';

        const input = document.createElement('input');
        input.id = 'assistant-input';
        input.type = 'text';
        input.className = 'assistant-input';
        input.placeholder = 'Ask about orgs, languages, 90h projects, deadlines...';
        input.setAttribute('aria-label', 'Ask GSoC Assistant');
        input.autocomplete = 'off';

        const sendBtn = document.createElement('button');
        sendBtn.type = 'submit';
        sendBtn.className = 'assistant-send-btn';
        sendBtn.setAttribute('aria-label', 'Send message');
        sendBtn.appendChild(createIcon('send'));

        form.appendChild(input);
        form.appendChild(sendBtn);

        panel.appendChild(header);
        panel.appendChild(messages);
        panel.appendChild(chipBar);
        panel.appendChild(form);

        document.body.appendChild(launcher);
        document.body.appendChild(panel);

        function scrollToBottom() {
            messages.scrollTop = messages.scrollHeight;
        }

        function renderSuggestions(list) {
            chipBar.textContent = '';
            (list || []).forEach((promptText) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'assistant-chip';
                chip.textContent = promptText;
                chip.addEventListener('click', () => {
                    submitQuery(promptText);
                });
                chipBar.appendChild(chip);
            });
        }

        function appendUserBubble(text) {
            const bubble = document.createElement('div');
            bubble.className = 'assistant-msg assistant-msg-user';
            bubble.textContent = text;
            messages.appendChild(bubble);
            scrollToBottom();
        }

        function appendBotReply(reply) {
            const bubble = document.createElement('div');
            bubble.className = 'assistant-msg assistant-msg-bot';

            const textEl = document.createElement('p');
            textEl.className = 'assistant-msg-text';
            textEl.textContent = reply.text;
            bubble.appendChild(textEl);

            if (Array.isArray(reply.bullets) && reply.bullets.length > 0) {
                const ul = document.createElement('ul');
                ul.className = 'assistant-msg-list';
                reply.bullets.forEach((item) => {
                    const li = document.createElement('li');
                    li.textContent = item;
                    ul.appendChild(li);
                });
                bubble.appendChild(ul);
            }

            if (Array.isArray(reply.cards) && reply.cards.length > 0) {
                const cardWrap = document.createElement('div');
                cardWrap.className = 'assistant-card-list';
                reply.cards.forEach((card) => {
                    cardWrap.appendChild(buildOrgCardElement(card));
                });
                bubble.appendChild(cardWrap);
            }

            messages.appendChild(bubble);
            renderSuggestions(reply.suggestions);
            scrollToBottom();
        }

        function seedGreeting() {
            messages.textContent = '';
            const starters = typeof getAssistantStarterSuggestions === 'function'
                ? getAssistantStarterSuggestions(getBookmarkedNames())
                : [];
            appendBotReply({
                text: 'Hi! Tell me your tech stack, preferred project size (90h, 175h, 350h), or ask about 2027 dates, proposals, and mentors.',
                cards: [],
                suggestions: starters
            });
        }

        function submitQuery(rawQuery) {
            const trimmed = String(rawQuery || '').trim();
            if (!trimmed) return;
            appendUserBubble(trimmed);
            const reply = buildAssistantReply(trimmed, {
                bookmarkedNames: getBookmarkedNames()
            });
            appendBotReply(reply);
        }

        function openPanel() {
            lastFocused = document.activeElement;
            isOpen = true;
            panel.hidden = false;
            launcher.setAttribute('aria-expanded', 'true');
            if (messages.childElementCount === 0) {
                seedGreeting();
            }
            input.focus();
        }

        function closePanel() {
            if (!isOpen) return;
            isOpen = false;
            panel.hidden = true;
            launcher.setAttribute('aria-expanded', 'false');
            if (lastFocused && typeof lastFocused.focus === 'function') {
                lastFocused.focus();
            } else {
                launcher.focus();
            }
        }

        launcher.addEventListener('click', () => {
            if (isOpen) closePanel();
            else openPanel();
        });

        closeBtn.addEventListener('click', closePanel);

        resetBtn.addEventListener('click', () => {
            seedGreeting();
            input.focus();
        });

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const value = input.value;
            input.value = '';
            submitQuery(value);
            input.focus();
        });

        // Prevent single-letter global shortcuts from firing while typing inside the assistant
        input.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') {
                event.stopPropagation();
            }
        });

        panel.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePanel();
                return;
            }
            if (event.key !== 'Tab') return;

            const focusable = Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR));
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];

            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mountAssistant);
    } else {
        mountAssistant();
    }
})();