const functions = require('firebase-functions/v1');
const database = require('./database');
const defaultParser = require('./parsers/default');

// Cache articles between scheduled runs where possible.
let _dbArticles;

exports.parseRSS = functions
    .runWith({ maxInstances: 1, timeoutSeconds: 60 })
    .pubsub.schedule('every 5 minutes')
    .onRun(async () => {
        functions.logger.info('Deal Hunter scan started');

        try {
            const dbFeeds = await database.fetchFeeds();

            if (!_dbArticles) {
                _dbArticles = await database.fetchArticles();
            }

            const articles = [];
            const newArticles = [];
            const updateArticles = [];

            for (const feed of dbFeeds) {
                if (feed.enabled) {
                    await defaultParser.parse(
                        feed,
                        _dbArticles,
                        articles,
                        newArticles,
                        updateArticles
                    );
                }
            }

            functions.logger.info(
                `Scan complete. New: ${newArticles.length}, Updated: ${updateArticles.length}`
            );
        } catch (error) {
            functions.logger.error('Deal Hunter scan failed', error);
        }

        return null;
    });
