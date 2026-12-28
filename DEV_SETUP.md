# Development Setup

To contribute to this project, you'll need to set up your development environment. Please follow the instructions below to ensure you have the necessary tools and dependencies installed.

## Prerequisites

Before you begin, make sure you have the following prerequisites installed on your system:

- **Node.js**: This project requires Node.js, a JavaScript runtime, to build and run. You can download and install Node.js from the official website: [Node.js Download](https://nodejs.org/).

  To check if Node.js is installed, open your terminal and run:

  ```bash
  node -v
  ```

  You should see the installed Node.js version.

## Installation

After ensuring you have Node.js installed, follow these steps to set up your development environment:

1. **Clone the Repository**: Fork and clone this repository to your local machine:

   ```bash
   git clone git@github.com:UmbrellaDocs/linkspector.git
   ```

2. **Change Directory**: Navigate to the project directory:

   ```bash
   cd linkspector
   ```

3. **Install Dependencies**: Use `npm` to install project dependencies:

   ```bash
   npm install
   ```

   This command will download and install all the required packages specified in the `package.json` file.

## Markdown parser

Linkspector parses Markdown with [Comrak](https://github.com/kivikakk/comrak), a Rust library, compiled to WebAssembly. The result is in `lib/markdown-parser-wasm.js`, so you don't need Rust unless you change the files in `parser/`.

To build the parser, install [rustup](https://rustup.rs), and run:

```bash
npm run build:parser
```

Commit the files that change in `lib/`.

## Contributing

You are now set up to contribute to the project! Follow the [Contributing Guidelines](CONTRIBUTING.md) for information on reporting issues, submitting pull requests, and more.
