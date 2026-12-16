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

async function main() {
    const config = readJson(configPath, { feeds: [] });
    const state = readJson(statePath, { version: 1, items: {} });
    const newDeals = [];
    const updatedDeals = [];

    for (const feed of config.feeds) {
        console.log('Checking ' + feed.name);

        const response = await fetch(feed.url, {
            headers: { 'user-agent': 'DealHunterCanada/1.0 (GitHub Actions RSS reader)' },
            signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
            throw new Error(feed.name + ' returned HTTP ' + response.status);
        }

        const xml = await response.text();
        const $ = cheerio.load(xml, { xmlMode: true });
        const entries = $('item');

        if (!entries.length) {
            throw new Error('No RSS items found in ' + feed.name + ' feed');
        }

        entries.each((index, element) => {
            const item = $(element);
            const title = item.find('title').first().text().trim();
            const link = item.find('link').first().text().trim();
            const guid = item.find('guid').first().text().trim() || link;
            const postedAt = item.find('pubDate').first().text().trim();

            if (!title || !link || !guid) return;

            const id = feed.id + ':' + guid;
            const previous = state.items[id];
            const deal = {
                id,
                source: feed.name,
                title,
                link,
                postedAt,
                firstSeenAt: previous ? previous.firstSeenAt : new Date().toISOString(),
            };

            if (!previous) {
                newDeals.push(deal);
                state.items[id] = deal;
            } else if (previous.title !== title || previous.link !== link) {
                updatedDeals.push(deal);
                state.items[id] = deal;
            }
        });

        console.log('Found ' + entries.length + ' feed entries.');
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
                lines.push('- [' + deal.title.replace(/\]/g, '\\]') + '](' + deal.link + ')');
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
