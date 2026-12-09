import { fileURLToPath } from 'url';
import path, { dirname } from 'path';
import webpack from 'webpack';
import nodeExternals from 'webpack-node-externals';
import CopyPlugin from "copy-webpack-plugin";
import { devtoolModuleFilenameTemplate } from './scripts/webpack-source-naming.mjs';


const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default {

    devtool: 'source-map',
    entry: {
        main: './dist/src/index.js'
    },
    output: {
        path: `${__dirname}/dist`, // Use __dirname here
        filename: 'bundle-common-js.cjs', // Use the '.cjs' extension for CJS
        libraryTarget: 'commonjs', // Use 'module' as the library target
        publicPath: '/', // Important for correct source map paths
        // Source names stay relative to the project root so maps are identical
        // across checkouts and never contain the build machine's absolute path.
        devtoolModuleFilenameTemplate,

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
