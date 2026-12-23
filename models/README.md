# Model

Resume matching uses [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
(Apache-2.0), converted to ONNX and quantized to 8 bits by [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2).
It maps text to 384-dimensional vectors.

`npm run model` downloads it here (about 23 MB). The Docker build and CI do this too.
