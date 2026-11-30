import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleBundleSchemaVersion} from '../src/bundle-schema.ts';

test('browser accepts legacy integer and stable major-one semver bundles',()=>{
  for(const version of [1,'1.0.0','1.1.0','1.0.0+build.7']) {
    assert.equal(compatibleBundleSchemaVersion(version),true,JSON.stringify(version));
  }
});

test('browser rejects malformed prerelease and incompatible major schemas',()=>{
  for(const version of [2,'2.0.0','1.0','1.1.0-alpha','1.18446744073709551616.0','1.0.18446744073709551616',null,undefined]) {
    assert.equal(compatibleBundleSchemaVersion(version),false,JSON.stringify(version));
  }
});
