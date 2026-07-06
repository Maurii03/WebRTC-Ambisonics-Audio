# Contributing to AmbiRTC

Thank you for your interest! This project is in active development. Here's how to help:

## Getting started

1. Fork the repository
2. Read `README.md` and `mcu/cmd/mcu/README.md` for setup instructions
3. Check the existing issues for things to work on

## Development workflow

- **Go code** (`mcu/`): `cd mcu && go test ./...`
- **JS code** (`client/`): `npm test` runs all Node unit tests
- **Python bridges** (`bridges/`): create a local venv, `pip install -r requirements.txt`

## Pull request guidelines

- Keep changes focused — one PR per feature or fix
- Update or add tests for any changed behavior
- Run the full test suite before submitting
- Update documentation (README) if you change the API or project structure

## Code style

- Go: standard `gofmt` / `go vet` — no extra linters required
- JavaScript: ES modules (`import`/`export`), no transpiler
- Python: PEP 8

## Questions?

Open a discussion or issue. We're friendly.
