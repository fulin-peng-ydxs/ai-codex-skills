# Python 项目命令识别

用于维护项目协作入口时识别 Python 技术栈、命令候选及需记录的项目差异。

## 识别

以下文件或结构用于发现 Python 组件，按实际用途区分独立项目、辅助脚本和示例：`pyproject.toml`、`requirements.txt`、`setup.py`、`setup.cfg`、`tox.ini`、`pytest.ini`、带 `__init__.py` 的包目录、`manage.py`、`app.py`、`main.py`、`backend/cli.py`。

需要读取：

- `pyproject.toml`：确认 `requires-python`、构建后端、pytest、ruff、mypy 和依赖。
- `requirements*.txt`：确认依赖版本下限。
- `README.md`、启动脚本、Docker 文件或进程配置：确认服务生命周期。
- 测试配置与实际用例：核对发现目录和文件匹配规则。使用 `unittest discover` 时，检查子目录中的用例能否被发现。混用 `test_*.py` 与 `*_test.py` 等命名时，核对各命令发现的用例，避免遗漏或重复执行。

## 命令选择

沿用项目指定的 Python 入口。未指定时，根据版本要求、虚拟环境和实际可用命令核实解释器。以下候选中的 `python` 代表该入口，如 `python3`：

- 环境：`python --version`
- 包工具：`python -m pip --version`
- 依赖：依赖已安装时使用 `python -m pip check`；只有仓库允许且必要时才执行安装。
- 测试：优先使用项目已有入口。没有独立测试配置时，结合当前组件的依赖声明、测试用例和导入语句识别框架及路径。例如，`requirements.txt` 声明 pytest 且用例位于 `tests/` 时，可核对 `python -m pytest tests -q`。不沿用其他组件的测试依据。
- Lint：仅当 Ruff 已配置或声明依赖时执行 `python -m ruff check .`。
- 构建：仅当项目声明可打包且 `build` 可用或已声明时执行 `python -m build`。
- 本地启动：优先使用仓库脚本；否则只有从代码确认入口后，才使用 `python -m <package>.cli serve`、`uvicorn module:app`、`fastapi dev`、`python manage.py runserver` 等框架命令，不根据目录名猜测。

## 技术栈特有记录

Python 项目补充 `pyproject.toml` 声明的 Python 要求范围、测试路径及范围；外部服务只有配置或文档能证明项目依赖时才写入。
