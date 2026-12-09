import { fileURLToPath } from 'url';
import { dirname } from 'path';
import webpack from 'webpack';
import nodeExternals from 'webpack-node-externals';
import CopyPlugin from "copy-webpack-plugin";
import path from "path";
import { devtoolModuleFilenameTemplate } from './scripts/webpack-source-naming.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));

export default {

    devtool: 'source-map', //generate sourcemaps so other projects can debug into stated
    mode: 'production',
    entry: {
        main: './dist/src/index.js'
    },
    output: {
        path: `${__dirname}/dist`, // Use __dirname here
        filename: 'bundle.mjs', // Use the '.mjs' extension for ESM
        module: true, // Indicate that this is an ES module
        libraryTarget: 'module', // Use 'module' as the library target
        publicPath: '/', // Important for correct source map paths
        // Source names stay relative to the project root so maps are identical
        // across checkouts and never contain the build machine's absolute path.
        // scripts/fix-source-maps.mjs rewrites the emitted maps to resolve
        // against the files shipped inside dist/.
        devtoolModuleFilenameTemplate,

    },
    experiments: {
        outputModule: true, // Enable the outputModule experiment
    },
    module: {
        rules: [
            {
                test: /\.js$/,
                exclude: [/node_modules/, `${__dirname}/dist/src/FancyLogger.js`, `${__dirname}/dist/src/CliCore.js`, `${__dirname}/dist/src/StatedREPL.js`],
                use: {
                    loader: 'babel-loader', // You can add Babel or other loaders here
                },
            },
        ],
    },
    resolve: {
        extensions: ['.ts', '.tsx', '.js'],
        fallback: {
            util: false,
            path: false,
            fs: false,
            winston: false,
            os:false,
            buffer:false,
            zlib: false,
            http: false,
            https:false,
            child_process: false
        }
    },
    plugins: [
        // Define global constants
        new webpack.DefinePlugin({
            BUILD_TARGET: JSON.stringify('web'),
        }),
        //make sure the .ts files go into dist for sourcemaps
        new CopyPlugin({
            patterns: [
                {
                    from: 'src/**/*.ts', // Match .ts files in src and subdirectories
                    to: ({ context, absoluteFilename }) => {
                        return path.relative(context, absoluteFilename);
                    },
                    globOptions: {
                        ignore: [
                            '**/test/**', // Exclude the src/test directory and its subdirectories
                        ],
                    },
                    noErrorOnMissing: true,
                },
                { from: 'stated.ts', to: 'stated.ts' },
            ],
        })
    ],


    node: false
};
