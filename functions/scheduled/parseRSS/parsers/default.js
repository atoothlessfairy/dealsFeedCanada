const functions = require('firebase-functions/v1');
const database = require('./../database');
const cheerio = require('cheerio');
const slickdealsParser = require('./slickdeals');
const ozbargainParser = require('./ozbargain');
const helpers = require('./../helpers');

/**
 * Parse RSS Feeds.
 * @param {Object} feed The feed to retrieve.
 * @param {Array} dbArticles An array of the articles in the DB.
 * @param {Array} articles An array of the articles being parsed.
 * @param {Array} newArticles An array of the new articles being parsed.
 * @param {Array} updateArticles An array of the articles to be update being parsed.
 */
module.exports.parse = async function(feed, dbArticles, articles, newArticles, updateArticles) {
    try {
        functions.logger.log('Parsing Feed ' + feed.id);

        const response = await fetch(feed.link, {
            method: 'get',
            signal: AbortSignal.timeout(5000),
        });

        if (response.ok) {
            const $ = cheerio.load(await response.text(), {
                xmlMode: true,
            });

            const feedElements = $('item');
            if (feedElements.length > 0) {
                feedElements.each((i, feedElement) => {
                    const article = {};
                    article.id = feed.id + '-' + $(feedElement).find('guid').text();
                    article.source = feed.id;
                    article.title = $(feedElement).find('title').text();
                    article.link = $(feedElement).find('link').text();
                    article.date = new Date();
                    article.posted_date = new Date($(feedElement).find('pubDate').text());
                    article.thumbnail = null;
                    article.score = null;
                    article.external_source = null;

                    if (feed.source === 'slickdeals') {
                        slickdealsParser.parse(feed, article, feedElement, $);
                    } else if (feed.source === 'ozbargain') {
                        ozbargainParser.parse(feed, article, feedElement, $);
                    }

                    articles.push(article);
                });

                await saveDB(feed, dbArticles, articles, newArticles, updateArticles);
            }
        } else {
            functions.logger.error('Parsing Feed ' + feed.id + ' failed', response);
        }
    } catch (e) {
        functions.logger.error('Parsing Feed ' + feed.id + ' failed', e);
    }
};

/**
 * Go through the articles and update DB if new.
 * @param {string} feed The originating feed.
 * @param {Array} dbArticles An array of the articles in the DB.
 * @param {Array} articles The articles parsed.
 * @param {Array} newArticles An array of the new articles being parsed.
 * @param {Array} updateArticles An array of the articles to be update being parsed.
 */
async function saveDB(feed, dbArticles, articles, newArticles, updateArticles) {
    for (const article of articles) {
        try {
            if (article.source !== feed.id) continue;

            const dbArticle = dbArticles.find((item) => item.id === article.id);

            if (!dbArticle) {
                functions.logger.log('New article: ' + article.id);
                await database.setArticle(article.id, article, false);
                dbArticles.push(article);
                newArticles.push(article);
            } else {
                const shouldUpdate =
                    dbArticle.title !== article.title ||
                    dbArticle.link !== article.link ||
                    dbArticle.thumbnail !== article.thumbnail ||
                    dbArticle.score !== article.score ||
                    dbArticle.external_source !== article.external_source;

                if (shouldUpdate && updateArticles.length < 10) {
                    Object.assign(dbArticle, article);
                    await database.setArticle(dbArticle.id, dbArticle, false);
                    updateArticles.push(dbArticle);
                    functions.logger.log('Updated article: ' + article.id);
                }
            }
        } catch (error) {
            functions.logger.error('Saving article ' + article.id + ' failed', error);
        }
    }

    const oneDayAgo = helpers.getDaysAgo(1);

    for (let i = dbArticles.length - 1; i >= 0; i--) {
        try {
            const dbArticle = dbArticles[i];

            if (dbArticle.source === feed.id) {
                const foundArticle = articles.find((item) => item.id === dbArticle.id);

                if (!foundArticle && dbArticle.posted_date < oneDayAgo) {
                    await database.deleteArticle(dbArticle.id);
                    dbArticles.splice(i, 1);
                }
            }
        } catch (error) {
            functions.logger.error('Error removing article', error);
        }
    }
}
