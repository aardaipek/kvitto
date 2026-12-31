// A database as version 0.8.0 wrote it, with made-up sessions. Generated with the code of that release; do not edit.
export const FIXTURE_0_8_0 = {
  "userVersion": 1,
  "applicationId": 1095324227,
  "schema": [
    "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE receipts (\n     provider TEXT NOT NULL, session_id TEXT NOT NULL, title TEXT, title_source TEXT,\n     answered INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, last_activity_at INTEGER, duration_ms INTEGER,\n     provider_cost_usd REAL, undetailed_usd REAL NOT NULL, warnings TEXT NOT NULL, fingerprint TEXT NOT NULL, complete INTEGER NOT NULL,\n     collector_version INTEGER NOT NULL, price_version TEXT NOT NULL, read_started_at INTEGER NOT NULL,\n     updated_at INTEGER NOT NULL,\n     PRIMARY KEY (provider, session_id)\n   )",
    "CREATE TABLE calls (\n     provider TEXT NOT NULL, session_id TEXT NOT NULL, call_id TEXT NOT NULL, at INTEGER, model TEXT NOT NULL,\n     message_index INTEGER NOT NULL, fresh INTEGER, write5m INTEGER, write1h INTEGER, read INTEGER, output INTEGER,\n     write_unknown INTEGER NOT NULL, cost_read_usd REAL, cost_other_usd REAL,\n     PRIMARY KEY (provider, session_id, call_id)\n   )",
    "CREATE INDEX calls_by_id ON calls (provider, call_id)"
  ],
  "tables": {
    "meta": [
      {
        "key": "collectorVersion",
        "value": "4"
      },
      {
        "key": "lastCollectedMs",
        "value": "1767225600000"
      }
    ],
    "settings": [
      {
        "key": "idleHours",
        "value": "48"
      },
      {
        "key": "hideOnShare",
        "value": "false"
      }
    ],
    "receipts": [
      {
        "provider": "claude-code",
        "session_id": "s1",
        "title": "placeholder request",
        "title_source": "prompt",
        "answered": 1,
        "archived": 0,
        "last_activity_at": 1767225660000,
        "duration_ms": 60000,
        "provider_cost_usd": 5,
        "undetailed_usd": 1,
        "warnings": "{\"unreadableLines\":0,\"unreadableFiles\":0,\"sharedCalls\":0,\"missingSource\":false,\"limitHit\":false,\"sources\":[],\"neededSources\":[],\"keptFromEarlier\":false,\"providerRecord\":null}",
        "fingerprint": "[{\"id\":\"a4762f9a7f51a0be0bfd940961aed9a2\",\"own\":true,\"size\":608,\"mtimeMs\":1798704097473.9504,\"hash\":\"89ae50e4591591e5c74cf71ff087719b85e293b8d3c3393fe848d3219821ef18\"}]",
        "complete": 1,
        "collector_version": 4,
        "price_version": "2026-12-30",
        "read_started_at": 1,
        "updated_at": 1798704097476
      },
      {
        "provider": "claude-code",
        "session_id": "s2",
        "title": "made up",
        "title_source": "custom",
        "answered": 1,
        "archived": 0,
        "last_activity_at": 1767225720000,
        "duration_ms": 120000,
        "provider_cost_usd": null,
        "undetailed_usd": 0,
        "warnings": "{\"unreadableLines\":1,\"unreadableFiles\":0,\"sharedCalls\":0,\"missingSource\":false,\"limitHit\":false,\"sources\":[],\"neededSources\":[],\"keptFromEarlier\":false,\"providerRecord\":null}",
        "fingerprint": "[{\"id\":\"61a755c7ab9db864c3a2640f68672949\",\"own\":true,\"size\":1024,\"mtimeMs\":1798704097477.327,\"hash\":\"5f541cd109bd3acf0478081869ceaf332f8f9a176ed04766a4570f7e2fe09861\"}]",
        "complete": 0,
        "collector_version": 4,
        "price_version": "2026-12-30",
        "read_started_at": 2,
        "updated_at": 1798704097478
      }
    ],
    "calls": [
      {
        "provider": "claude-code",
        "session_id": "s1",
        "call_id": "a",
        "at": 1767225660000,
        "model": "claude-opus-5-6",
        "message_index": 1,
        "fresh": 1000000,
        "write5m": 0,
        "write1h": 0,
        "read": 0,
        "output": 0,
        "write_unknown": 0,
        "cost_read_usd": 0,
        "cost_other_usd": 4
      },
      {
        "provider": "claude-code",
        "session_id": "s2",
        "call_id": "b",
        "at": 1767225660000,
        "model": "claude-opus-5-6",
        "message_index": 1,
        "fresh": 1000,
        "write5m": 0,
        "write1h": 0,
        "read": 5000,
        "output": 20,
        "write_unknown": 0,
        "cost_read_usd": 0.001,
        "cost_other_usd": 0.0044
      },
      {
        "provider": "claude-code",
        "session_id": "s2",
        "call_id": "c",
        "at": 1767225720000,
        "model": "claude-future-9",
        "message_index": 1,
        "fresh": 0,
        "write5m": 0,
        "write1h": 0,
        "read": 0,
        "output": 5,
        "write_unknown": 0,
        "cost_read_usd": null,
        "cost_other_usd": null
      }
    ]
  },
  "totals": [
    [
      "s2",
      "made up",
      6025,
      null,
      120000,
      0
    ],
    [
      "s1",
      "placeholder request",
      1000000,
      5,
      60000,
      1
    ]
  ]
};
