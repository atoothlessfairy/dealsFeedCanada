const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');

const root = path.resolve(__dirname, '../../..');
const configPath = path.join(root, '.github/data/feeds.json');
const statePath = path.join(root, '.github/data/deals.json');

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') return fallback;
        throw error;
    }
}

function readEntryLink(entry) {
    const link = entry.find('link').first();
    return (link.attr('href') || link.text() || '').trim();
}

// Give likely pricing mistakes a dedicated tag and a higher review priority.
function classifyDeal(title, description) {
    const text = (title + ' ' + description).toLowerCase().replace(/[–—]/g, '-');
    const priceErrorPatterns = [
        /\bprice\s*error\b/,
        /\bpricing\s*error\b/,
        /\bprice\s*mistake\b/,
        /\bpricing\s*mistake\b/,
        /\bmis[- ]?priced?\b/,
        /\bmisprice\b/,
        /\bincorrect\s+price\b/,
        /\bwrong\s+price\b/,
        /\bpricing\s+glitch\b/,
        /\bprice\s+glitch\b/,
        /\bpricing\s+typo\b/,
        /\bprice\s+typo\b/,
        /\btypo\s+in\s+(?:the\s+)?price\b/,
        /\bpriced\s+incorrectly\b/,
    ];
    const tags = [];
    if (priceErrorPatterns.some((pattern) => pattern.test(text))) tags.push('price error');
    return {
        tags,
        priorityScore: tags.includes('price error') ? 100 : 0,
        priorityReason: tags.includes('price error') ? 'Possible retailer pricing error' : '',
    };
}

async function main() {
    const config = readJson(configPath, { feeds: [] });
    const state = readJson(statePath, { version: 1, items: {} });
    const newDeals = [];
    const updatedDeals = [];

    for (const feed of config.feeds) {
        console.log('Checking ' + feed.name);

        const response = await fetch(feed.url, {
            headers: {
                'user-agent': 'DealHunterCanada/1.0 (GitHub Actions RSS reader)',
                'accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
            },
            signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
            throw new Error(feed.name + ' returned HTTP ' + response.status);
        }

        const xml = await response.text();
        const $ = cheerio.load(xml, { xmlMode: true });
        // RedFlagDeals may return Atom (<entry>) as well as RSS (<item>).
        const entries = $('item, entry');

        if (!entries.length) {
            const rootName = $('*').first().prop('tagName') || 'unknown';
            throw new Error(feed.name + ' returned XML but no RSS <item> or Atom <entry> elements (root: ' + rootName + ')');
        }

        let validEntries = 0;

        entries.each((index, element) => {
            const item = $(element);
            const title = item.children('title').first().text().trim() || item.find('title').first().text().trim();
            const description = item.children('description, summary, content').first().text().trim()
                || item.find('description, summary, content').first().text().trim();
            const classification = classifyDeal(title, description);
            const link = readEntryLink(item);
            const guid = item.children('guid').first().text().trim()
                || item.children('id').first().text().trim()
                || item.find('guid').first().text().trim()
                || link;
            const postedAt = item.children('pubDate').first().text().trim()
                || item.children('published').first().text().trim()
                || item.children('updated').first().text().trim()
                || item.find('pubDate, published, updated').first().text().trim();

            if (!title || !link || !guid) return;
            validEntries++;

            const id = feed.id + ':' + guid;
            const previous = state.items[id];
            const deal = {
                id,
                source: feed.name,
                title,
                description,
                link,
                postedAt,
                ...classification,
                firstSeenAt: previous ? previous.firstSeenAt : new Date().toISOString(),
            };

            if (!previous) {
                newDeals.push(deal);
                state.items[id] = deal;
            } else if (previous.title !== title || previous.link !== link || previous.description !== description || JSON.stringify(previous.tags || []) !== JSON.stringify(deal.tags || [])) {
                updatedDeals.push(deal);
                state.items[id] = deal;
            }
        });

        if (!validEntries) {
            throw new Error(feed.name + ' feed contained entries, but none had a usable title and link');
        }

        console.log('Found ' + validEntries + ' usable feed entries.');
    }

    const allDeals = Object.values(state.items);
    allDeals.sort((a, b) => {
        const aDate = Date.parse(a.postedAt) || Date.parse(a.firstSeenAt) || 0;
        const bDate = Date.parse(b.postedAt) || Date.parse(b.firstSeenAt) || 0;
        return bDate - aDate;
    });

    state.items = Object.fromEntries(allDeals.slice(0, 300).map((deal) => [deal.id, deal]));

    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) {
        const lines = [
            '# Deal Hunter scan',
            '',
            '- New deals: **' + newDeals.length + '**',
            '- Updated deals: **' + updatedDeals.length + '**',
            '- Tracked deals: **' + Object.keys(state.items).length + '**',
            '',
        ];

        if (newDeals.length) {
            lines.push('## New deals', '');
            for (const deal of newDeals) {
                const priorityTag = deal.tags && deal.tags.includes('price error') ? '**🚨 PRICE ERROR — HIGH PRIORITY** ' : '';
                lines.push('- ' + priorityTag + '[' + deal.title.replace(/\]/g, '\\]') + '](' + deal.link + ')');
            }
        } else {
            lines.push('No new deals since the previous scan.', '');
        }

        if (updatedDeals.length) {
            lines.push('## Updated deals', '');
            for (const deal of updatedDeals) {
                lines.push('- [' + deal.title.replace(/\]/g, '\\]') + '](' + deal.link + ')');
            }
        }

        fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
    }

    console.log('Scan complete. New: ' + newDeals.length + ', updated: ' + updatedDeals.length);
}

main().catch((error) => {
    console.error('Deal Hunter scan failed:', error);
    process.exitCode = 1;
});
