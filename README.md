# api

A small task tracker API storing tasks in Postgres. Set `DATABASE_URL` to the Postgres connection string. `PORT` defaults to 3000. The service retries the database connection every 2 seconds for up to 2 minutes; until connected, data routes and `/health` return 503.

Task shape: `{ "id": 1, "title": "...", "assignee": "..."|null, "due_date": "YYYY-MM-DD"|null, "status": "To Do"|"In Progress"|"Done" }`

## Endpoints

### GET /
Returns service description and endpoint list.
```
curl http://localhost:3000/
```

### GET /health
Returns `200 {"ok":true}` when ready, otherwise `503`.
```
curl http://localhost:3000/health
```

### GET /tasks
Returns an array of tasks.
```
curl http://localhost:3000/tasks
```

### POST /tasks
Body: `{ "title": string (required), "assignee": string?, "due_date": "YYYY-MM-DD"?, "status": "To Do"|"In Progress"|"Done"? }` (status defaults to To Do). Returns 201 with the created task; 400 on invalid input.
```
curl -X POST http://localhost:3000/tasks -H 'Content-Type: application/json' -d '{"title":"Write docs","assignee":"Ana","due_date":"2025-01-31","status":"To Do"}'
```

### GET /tasks/{id}
Returns the task, or 404.
```
curl http://localhost:3000/tasks/1
```

### PATCH /tasks/{id}
Body: any of `title`, `assignee`, `due_date`, `status` (at least one). Returns the updated task; 400 on invalid input, 404 if missing.
```
curl -X PATCH http://localhost:3000/tasks/1 -H 'Content-Type: application/json' -d '{"status":"Done"}'
```
