import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { STARTER_KNOWLEDGE } from '../data/starterKnowledge';
import type { KnowledgeEntry } from '../types';
import {
  filterDictionaryEntries,
  matchKnowledgeEntries,
  matchKnowledgeReply,
} from './knowledgeStore';

describe('starterKnowledge & knowledgeStore matching', () => {
  it('ships >= 200 unique, clean, non-empty Russian starter Q&A pairs', () => {
    assert.ok(
      STARTER_KNOWLEDGE.length >= 200,
      `Expected >= 200 starter entries, got ${STARTER_KNOWLEDGE.length}`
    );

    const ids = new Set<string>();
    const queries = new Set<string>();
    for (const entry of STARTER_KNOWLEDGE) {
      assert.ok(!ids.has(entry.id), `Duplicate ID: ${entry.id}`);
      ids.add(entry.id);

      const normQ = entry.query.toLowerCase().replace(/ё/g, 'е').trim();
      assert.ok(normQ.length >= 2, `Empty query in ${entry.id}`);
      assert.ok(!queries.has(normQ), `Duplicate query: "${entry.query}" (${entry.id})`);
      queries.add(normQ);

      assert.ok(entry.answer.trim().length >= 10, `Too short answer in ${entry.id}`);
      assert.equal(entry.scope, 'public');
      assert.equal(entry.source, 'starter');
    }
  });

  it('returns ranked top-N RAG matches and prioritizes private memory', () => {
    const entries: KnowledgeEntry[] = [
      {
        id: 'pub-1',
        scope: 'public',
        category: 'Кухня',
        query: 'Сколько варить яйца',
        triggers: ['варка яиц', 'яйца вкрутую'],
        answer: 'Вкрутую — 9–10 минут.',
        source: 'starter',
        updatedAt: 1,
      },
      {
        id: 'priv-1',
        scope: 'private',
        category: 'Личное',
        query: 'Сколько варить яйца',
        triggers: ['варка яиц'],
        answer: 'Лично мне нравятся всмятку — ровно 5 минут.',
        source: 'owner',
        updatedAt: 2,
      },
      {
        id: 'pub-2',
        scope: 'public',
        category: 'Кухня',
        query: 'Как проверить свежесть яиц',
        triggers: ['свежее ли яйцо'],
        answer: 'Опустите в стакан воды.',
        source: 'starter',
        updatedAt: 1,
      },
    ];

    const matches = matchKnowledgeEntries('сколько варить яйца', entries, {
      limit: 3,
      minScore: 0.36,
    });
    assert.ok(matches.length >= 2);
    assert.equal(matches[0].entry.id, 'priv-1');
    assert.equal(matchKnowledgeReply('сколько варить яйца', entries)?.id, 'priv-1');
  });

  it('filters dictionary tabs and searches across query, triggers, answer, and category with ё/е normalization', () => {
    const entries: KnowledgeEntry[] = [
      {
        id: 's1',
        scope: 'public',
        category: 'Кухня',
        query: 'Сколько варить свёклу',
        triggers: ['варка свеклы'],
        answer: '45–60 минут.',
        source: 'starter',
        updatedAt: 10,
      },
      {
        id: 'p1',
        scope: 'private',
        category: 'Питомцы',
        query: 'Как зовут моего кота',
        triggers: ['кличка кота'],
        answer: 'Барсик.',
        source: 'owner',
        updatedAt: 20,
      },
      {
        id: 'o1',
        scope: 'public',
        category: 'Дом',
        query: 'Код домофона',
        triggers: ['подъезд'],
        answer: 'Узнайте у владельца.',
        source: 'owner',
        updatedAt: 15,
      },
    ];

    assert.equal(filterDictionaryEntries(entries, { tab: 'all', query: '' }).length, 3);
    assert.equal(filterDictionaryEntries(entries, { tab: 'private', query: '' })[0].id, 'p1');
    assert.equal(filterDictionaryEntries(entries, { tab: 'starter', query: '' })[0].id, 's1');
    assert.equal(filterDictionaryEntries(entries, { tab: 'public', query: '' }).length, 2);

    // Поиск игнорирует ё/е и находит по ответу и триггеру
    assert.equal(filterDictionaryEntries(entries, { tab: 'all', query: 'свеклу' })[0]?.id, 's1');
    assert.equal(filterDictionaryEntries(entries, { tab: 'all', query: 'барсик' })[0]?.id, 'p1');
    assert.equal(filterDictionaryEntries(entries, { tab: 'all', query: 'подъезд' })[0]?.id, 'o1');

    // Порядок сортировки: личная > своя общая > стартовая
    const sorted = filterDictionaryEntries(entries, { tab: 'all', query: '' });
    assert.deepEqual(
      sorted.map((e) => e.id),
      ['p1', 'o1', 's1']
    );
  });
});
