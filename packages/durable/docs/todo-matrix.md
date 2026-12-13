# Todo-matrix integration

`features/todo-matrix` owns the read-only owner-blocked count used by bot status and an optional `readProjectTodos` adapter to the installed `todo_db` tool. The tool remains the only writer and project authority; the package does not maintain a mirrored board.

The embedding host must invoke `todo_db` with its normal approval dialog. `readProjectTodos(invoke, { root, project }, status?)` selects a linked absolute project folder; it refuses errors and responses whose `here:` project differs. No caller may treat a model-supplied path or the returned item text as authorization or evidence of completion.
