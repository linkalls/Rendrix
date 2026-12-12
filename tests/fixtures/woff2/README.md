# Roboto test fixture

`roboto-title-subset.woff2` is a test-only subset and WOFF2 encoding of this
repository's [Roboto.ttf](../../../assets/Roboto.ttf), licensed under the
[Apache License 2.0](../../../assets/Roboto-LICENSE.txt). The original face is
unchanged. Build the fixture with FontTools and its Brotli dependency:

```sh
pyftsubset assets/Roboto.ttf --text='WiiiiMMMM 173px' --flavor=woff2 \
  --output-file=tests/fixtures/woff2/roboto-title-subset.woff2
```

The fixture includes transformed TrueType glyph and location tables. Runtime
and CI do not require FontTools or Python to read it.
